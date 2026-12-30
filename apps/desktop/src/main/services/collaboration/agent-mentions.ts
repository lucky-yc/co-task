export interface MentionableAgent {
  id: string;
  name: string;
  enabled?: boolean;
}

export interface LeadingAgentMention<T extends MentionableAgent = MentionableAgent> {
  agent: T;
  rest: string;
}

export interface DelegationDirective<T extends MentionableAgent = MentionableAgent> {
  agent: T;
  task: string;
  raw: string;
}

const ASCII_WORD = /[A-Za-z0-9_-]/;

function matchAgentAt<T extends MentionableAgent>(
  text: string,
  agents: readonly T[],
  allowDisabled: boolean
): { agent: T; rest: string } | null {
  if (!text.startsWith('@')) return null;
  const sorted = agents
    .filter((agent) => (allowDisabled || agent.enabled !== false) && agent.name.trim().length > 0)
    .slice()
    .sort((left, right) => right.name.trim().length - left.name.trim().length);
  for (const agent of sorted) {
    const name = agent.name.trim();
    const head = text.slice(0, 1 + name.length);
    if (head.toLowerCase() !== `@${name}`.toLowerCase()) continue;
    const next = text[1 + name.length] ?? '';
    if (next && ASCII_WORD.test(next)) continue;
    const rest = text
      .slice(1 + name.length)
      .replace(/^[\s\u3000:：,，、\-—]+/u, '')
      .trim();
    return { agent, rest };
  }
  return null;
}

export function resolveLeadingAgentMention<T extends MentionableAgent>(
  text: string,
  agents: readonly T[]
): LeadingAgentMention<T> | null {
  const trimmed = text.trimStart();
  const matched = matchAgentAt(trimmed, agents, false);
  if (!matched) return null;
  return { agent: matched.agent, rest: matched.rest };
}

/**
 * Extracts delegation directives from agent output. A directive must be a
 * standalone line beginning with a known agent mention such as `@WorkBuddy do X`.
 * Fenced code blocks are ignored so quoted examples are not executed.
 */
export function parseDelegationDirectives<T extends MentionableAgent>(
  text: string,
  agents: readonly T[]
): DelegationDirective<T>[] {
  const directives: DelegationDirective<T>[] = [];
  let inFence = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !line.startsWith('@')) continue;
    const matched = matchAgentAt(line, agents, false);
    if (!matched || !matched.rest) continue;
    directives.push({ agent: matched.agent, task: matched.rest, raw: line });
  }
  return directives;
}
