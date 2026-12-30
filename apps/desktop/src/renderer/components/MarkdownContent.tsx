import { createContext, isValidElement, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Copy } from 'lucide-react';
import { usePrototypeStore } from '../store';
import { copyTextToClipboard } from '../lib/clipboard';
import { mapInlineTokenChildren } from '../lib/inlineTokens';

function nodeText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(nodeText).join('');
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return nodeText(node.props.children);
  }
  return '';
}

function MarkdownCodeBlock({ children }: { children?: ReactNode }) {
  const pushToast = usePrototypeStore((state) => state.pushToast);
  const [copied, setCopied] = useState(false);
  const resetTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (resetTimer.current !== null) {
        window.clearTimeout(resetTimer.current);
      }
    },
    []
  );

  const codeElement = isValidElement<{ className?: string }>(children) ? children : null;
  const language = /language-([\w+#.-]+)/.exec(codeElement?.props.className ?? '')?.[1] ?? '';
  const code = nodeText(children).replace(/\n$/, '');

  const handleCopy = async () => {
    if (!code) {
      return;
    }
    try {
      await copyTextToClipboard(code);
      setCopied(true);
      if (resetTimer.current !== null) {
        window.clearTimeout(resetTimer.current);
      }
      resetTimer.current = window.setTimeout(() => setCopied(false), 1600);
      pushToast('已复制代码', 'success');
    } catch {
      pushToast('复制失败，请稍后重试', 'warning');
    }
  };

  return (
    <div className="md-code">
      <div className="md-code__bar">
        <span className="md-code__lang">{language || '代码'}</span>
        <button
          type="button"
          className="md-code__copy"
          data-copied={copied ? 'true' : undefined}
          aria-label={copied ? '已复制代码' : '复制代码'}
          title={copied ? '已复制代码' : '复制代码'}
          disabled={!code}
          onClick={() => void handleCopy()}
        >
          {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre>{children}</pre>
    </div>
  );
}

function MarkdownTable({ children }: { children?: ReactNode }) {
  return (
    <div className="md-table" role="group" aria-label="表格" tabIndex={0}>
      <table>{children}</table>
    </div>
  );
}

const EMPTY_KNOWN_TOKENS: readonly string[] = [];
const KnownTokensContext = createContext<readonly string[]>(EMPTY_KNOWN_TOKENS);

function withTokens(Tag: 'p' | 'li' | 'strong' | 'em' | 'del' | 'h1' | 'h2' | 'h3' | 'h4' | 'blockquote') {
  return function TokenNode({ children }: { children?: ReactNode }) {
    const knownTokens = useContext(KnownTokensContext);
    return <Tag>{mapInlineTokenChildren(children, 'mdtoken', knownTokens)}</Tag>;
  };
}

const MARKDOWN_REMARK_PLUGINS = [remarkGfm];
const MARKDOWN_COMPONENTS: Components = {
  pre: MarkdownCodeBlock,
  table: MarkdownTable,
  p: withTokens('p'),
  li: withTokens('li'),
  strong: withTokens('strong'),
  em: withTokens('em'),
  del: withTokens('del'),
  h1: withTokens('h1'),
  h2: withTokens('h2'),
  h3: withTokens('h3'),
  h4: withTokens('h4')
};

export function MarkdownContent({
  text,
  knownTokens = EMPTY_KNOWN_TOKENS
}: {
  text: string;
  knownTokens?: readonly string[];
}) {
  return (
    <KnownTokensContext.Provider value={knownTokens}>
      <div className="tl-markdown ui-prose">
        <ReactMarkdown remarkPlugins={MARKDOWN_REMARK_PLUGINS} components={MARKDOWN_COMPONENTS}>
          {text}
        </ReactMarkdown>
      </div>
    </KnownTokensContext.Provider>
  );
}
