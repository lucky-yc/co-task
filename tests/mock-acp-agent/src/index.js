#!/usr/bin/env node
import process from 'node:process';
import { MockAcpAgent } from './agent.js';
import { DEFAULT_PROFILE, PROFILE_NAMES, isProfileName } from './profiles.js';

const USAGE = [
  'Usage: node tests/mock-acp-agent/src/index.js [options]',
  '',
  'Options:',
  '  --profile <name>            full | list-only | load-only | resume-only | unsupported',
  '                              (default: MOCK_ACP_PROFILE env, then "full")',
  '  --emit-draft-token-usage    Also emit the experimental Draft sessionUpdate "token_usage"',
  '                              during runs (or set MOCK_ACP_EMIT_DRAFT=1)',
  '  --fail-resume               Make session/resume fail with an internal error (tests load fallback)',
  '  --auth                      Enable mock ACP auth methods (or set MOCK_ACP_AUTH=1)',
  '  --help                      Show this help on stderr',
  '',
  'Environment:',
  '  MOCK_ACP_PROFILE            Default profile when --profile is not given',
  '  MOCK_ACP_EMIT_DRAFT         "1" enables Draft token_usage updates; safe under host env sanitization',
  '  MOCK_ACP_DRAFT_TOKEN_USAGE  "1" is an equivalent alias for direct runs (stripped by host sanitizers)',
  '  MOCK_ACP_DEFAULT_CWD        cwd reported by session/list when no cwd was supplied yet',
  '  MOCK_ACP_REPLAY_EXTRA_MESSAGES  Extra bulk agent_message_chunk updates appended during session/load',
  '                              (integer 0-50000, default 0; for large replay perf fixtures)',
  '  MOCK_ACP_SESSION_CONFIG_OPTIONS  Config options mode: "1" Qoder-style model/thought_level, "0" disabled, unset default mock model',
  '  MOCK_ACP_CONFIG_LOG         Append successful session/set_config_option changes as JSON lines',
  '  MOCK_ACP_CONFIG_REJECT_IDS  Comma-separated config ids that fail set_config_option with -32603',
  '  MOCK_ACP_CONFIG_NULL_CATEGORY  "1" returns config options with category null (matched by id)',
  '  MOCK_ACP_CONFIG_MODEL_CHOICES  Comma-separated subset of model values exposed in config options',
  '  MOCK_ACP_LOAD_DELAY_MS      Delay session/load by N milliseconds (tests timeout propagation)',
  '  MOCK_ACP_AUTH               "1" enables authenticate/auth/status/logout and authMethods',
  '  MOCK_ACP_AUTH_INITIAL       Initial state: authenticated | unauthenticated | unknown (default authenticated)',
  '  MOCK_ACP_AUTH_STATE_FILE    Read/write auth state file instead of relying only on initial env',
  '  MOCK_ACP_AUTH_MODE          authenticate behavior: immediate | noop | error | hang',
  '  MOCK_ACP_AUTH_URL           authUrl emitted in _codebuddy.ai/authUrl notification',
  '',
  'stdout carries newline-delimited JSON-RPC 2.0 only; logs go to stderr.',
  ''
].join('\n');

function log(message) {
  process.stderr.write(`[mock-acp-agent] ${message}\n`);
}

function parseArgs(argv) {
  const args = { profile: undefined, emitDraftTokenUsage: undefined, failResume: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--profile') {
      const value = argv[index + 1];
      if (value === undefined) {
        throw new Error('--profile requires a value');
      }
      args.profile = value;
      index += 1;
    } else if (arg.startsWith('--profile=')) {
      args.profile = arg.slice('--profile='.length);
    } else if (arg === '--emit-draft-token-usage') {
      args.emitDraftTokenUsage = true;
    } else if (arg === '--fail-resume') {
      args.failResume = true;
    } else if (arg === '--auth') {
      args.auth = true;
    } else if (arg === '--help' || arg === '-h') {
      args.help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

function envFlag(value) {
  return value === '1' || value === 'true' || value === 'TRUE';
}

function parseExtraReplayMessages() {
  const raw = process.env.MOCK_ACP_REPLAY_EXTRA_MESSAGES;
  if (raw === undefined || raw === '') {
    return 0;
  }
  if (!/^\d+$/.test(raw)) {
    log(`Invalid MOCK_ACP_REPLAY_EXTRA_MESSAGES "${raw}". Expected an integer between 0 and 50000`);
    process.exit(2);
  }
  const count = Number(raw);
  if (!Number.isSafeInteger(count) || count > 50_000) {
    log(`Invalid MOCK_ACP_REPLAY_EXTRA_MESSAGES "${raw}". Expected an integer between 0 and 50000`);
    process.exit(2);
  }
  return count;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    log(error.message);
    process.stderr.write(USAGE);
    process.exit(2);
  }

  if (args.help) {
    process.stderr.write(USAGE);
    process.exit(0);
  }

  const profile = args.profile ?? process.env.MOCK_ACP_PROFILE ?? DEFAULT_PROFILE;
  if (!isProfileName(profile)) {
    log(`Invalid profile "${profile}". Expected one of: ${PROFILE_NAMES.join(', ')}`);
    process.exit(2);
  }

  const emitDraftTokenUsage =
    args.emitDraftTokenUsage ??
    (envFlag(process.env.MOCK_ACP_EMIT_DRAFT) ||
      envFlag(process.env.MOCK_ACP_DRAFT_TOKEN_USAGE));
  const defaultCwd = process.env.MOCK_ACP_DEFAULT_CWD || process.cwd();
  const extraReplayMessages = parseExtraReplayMessages();
  const authEnabled = args.auth || envFlag(process.env.MOCK_ACP_AUTH);
  const authInitialState = process.env.MOCK_ACP_AUTH_INITIAL || 'authenticated';
  const authStateFile = process.env.MOCK_ACP_AUTH_STATE_FILE || null;
  const authMode = process.env.MOCK_ACP_AUTH_MODE || 'immediate';
  const authUrl =
    process.env.MOCK_ACP_AUTH_URL || 'https://www.codebuddy.cn/mock-login?code=cotask';

  let shuttingDown = false;
  const agent = new MockAcpAgent({
    profile,
    emitDraftTokenUsage,
    extraReplayMessages,
    failResume: args.failResume,
    authEnabled,
    authInitialState,
    authStateFile,
    authMode,
    authUrl,
    input: process.stdin,
    output: process.stdout,
    defaultCwd,
    log,
    onShutdown: () => shutdown(0)
  });

  function shutdown(code) {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    agent.beginShutdown();
    process.exitCode = code;
    const force = setTimeout(() => process.exit(code), 500);
    force.unref?.();
    try {
      // Flush pending stdout frames before exiting.
      process.stdout.write('', () => {
        clearTimeout(force);
        process.exit(code);
      });
    } catch {
      clearTimeout(force);
      process.exit(code);
    }
  }

  process.stdout.on('error', () => shutdown(0));
  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));
  process.on('SIGBREAK', () => shutdown(0));

  log(`starting (profile=${profile}, draftTokenUsage=${emitDraftTokenUsage}, extraReplayMessages=${extraReplayMessages}, auth=${authEnabled}, cwd=${defaultCwd})`);
  agent.start();
}

main();
