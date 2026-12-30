import { isValidElement, type ReactNode } from 'react';

const TOKEN_PATTERN = /(^|[\s\u3000])([@/][^\s@]+)/g;
const TRAILING_PUNCTUATION = /[.,;:!?，。；：！？、)）\]】]+$/;
const BOUNDARY = /[\s\u3000]/;

interface TokenSpan {
  start: number;
  end: number;
  known: boolean;
}

function collectTokenSpans(text: string, knownTokens: readonly string[]): TokenSpan[] {
  const spans: TokenSpan[] = [];
  // Palette insertions can contain spaces (file paths, task titles), so match them verbatim.
  for (const known of knownTokens) {
    if (!known) continue;
    let from = 0;
    while (from < text.length) {
      const index = text.indexOf(known, from);
      if (index < 0) break;
      if (index === 0 || BOUNDARY.test(text[index - 1] ?? '')) {
        spans.push({ start: index, end: index + known.length, known: true });
        from = index + known.length;
      } else {
        from = index + 1;
      }
    }
  }
  TOKEN_PATTERN.lastIndex = 0;
  let match = TOKEN_PATTERN.exec(text);
  while (match) {
    const lead = match[1] ?? '';
    const rawToken = match[2] ?? '';
    const suffixMatch = TRAILING_PUNCTUATION.exec(rawToken);
    const suffix = suffixMatch ? suffixMatch[0] : '';
    const token = suffix ? rawToken.slice(0, -suffix.length) : rawToken;
    const tokenStart = match.index + lead.length;
    if (token.length > 1) {
      spans.push({ start: tokenStart, end: tokenStart + token.length, known: false });
    }
    match = TOKEN_PATTERN.exec(text);
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end || Number(b.known) - Number(a.known));
  const accepted: TokenSpan[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start < cursor) continue;
    accepted.push(span);
    cursor = span.end;
  }
  return accepted;
}

export function renderInlineTokens(
  text: string,
  keyPrefix = 'token',
  knownTokens: readonly string[] = []
): ReactNode[] {
  const spans = collectTokenSpans(text, knownTokens);
  if (spans.length === 0) return text ? [text] : [];
  const nodes: ReactNode[] = [];
  let cursor = 0;
  spans.forEach((span, index) => {
    if (span.start > cursor) {
      nodes.push(text.slice(cursor, span.start));
    }
    nodes.push(
      <span key={`${keyPrefix}-${index}`} className="token-chip">
        {text.slice(span.start, span.end)}
      </span>
    );
    cursor = span.end;
  });
  if (cursor < text.length) {
    nodes.push(text.slice(cursor));
  }
  return nodes;
}

export function mapInlineTokenChildren(
  children: ReactNode,
  keyPrefix = 'mdtoken',
  knownTokens: readonly string[] = []
): ReactNode {
  if (typeof children === 'string') {
    return renderInlineTokens(children, keyPrefix, knownTokens);
  }
  if (Array.isArray(children)) {
    return children.map((child, index) =>
      typeof child === 'string'
        ? renderInlineTokens(child, `${keyPrefix}-${index}`, knownTokens)
        : child
    );
  }
  if (isValidElement(children)) {
    return children;
  }
  return children;
}
