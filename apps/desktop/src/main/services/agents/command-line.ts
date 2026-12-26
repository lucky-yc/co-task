import { AppError } from '@cotask/core';

const MAX_COMMAND_LENGTH = 1024;
const MAX_TOKENS = 64;
const MAX_TOKEN_LENGTH = 2048;

function invalid(message: string): AppError {
  return new AppError('VALIDATION_FAILED', message);
}

export interface ParsedAgentCommand {
  command: string;
  args: string[];
}

export function parseAgentCommandLine(commandLine: string): ParsedAgentCommand {
  if (/[\0\r\n]/.test(commandLine)) {
    throw invalid('启动命令不能包含控制字符');
  }
  const tokens: string[] = [];
  let token = '';
  let tokenStarted = false;
  let quote: '"' | "'" | null = null;

  const pushToken = (): void => {
    if (!tokenStarted) return;
    tokens.push(token);
    if (tokens.length > MAX_TOKENS) {
      throw invalid('启动命令参数过多');
    }
    token = '';
    tokenStarted = false;
  };

  for (let index = 0; index < commandLine.length; index += 1) {
    const char = commandLine[index]!;
    if (quote === "'") {
      if (char === "'") {
        quote = null;
      } else {
        token += char;
      }
      continue;
    }
    if (quote === '"') {
      if (char === '"') {
        quote = null;
      } else if (char === '\\' && (commandLine[index + 1] === '"' || commandLine[index + 1] === '\\')) {
        token += commandLine[index + 1];
        index += 1;
      } else {
        token += char;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      tokenStarted = true;
      continue;
    }
    if (/\s/.test(char)) {
      pushToken();
      continue;
    }
    token += char;
    tokenStarted = true;
    if (token.length > MAX_TOKEN_LENGTH) {
      throw invalid('启动命令参数过长');
    }
  }
  if (quote !== null) {
    throw invalid('启动命令存在未闭合的引号');
  }
  pushToken();
  const [command, ...args] = tokens;
  if (!command) {
    throw invalid('请填写 ACP 启动命令');
  }
  if (command.length > MAX_COMMAND_LENGTH) {
    throw invalid('启动命令过长');
  }
  return { command, args };
}
