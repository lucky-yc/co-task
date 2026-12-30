import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MarkdownContent } from '../src/renderer/components/MarkdownContent';

function render(text: string, knownTokens: readonly string[] = []): string {
  return renderToStaticMarkup(createElement(MarkdownContent, { text, knownTokens }));
}

describe('renderer: MarkdownContent', () => {
  it('keeps mentions with spaces as a single chip when known tokens are provided', () => {
    const html = render('4. @Qoder CN 你好小Q，再问一次', ['@Qoder CN']);
    expect(html).toContain('<span class="token-chip">@Qoder CN</span>');
    expect(html).not.toContain('<span class="token-chip">@Qoder</span>');
  });

  it('renders GFM tables instead of raw pipe text', () => {
    const html = render(
      [
        '| 对比 | JavaScript | TypeScript |',
        '| --- | --- | --- |',
        '| 类型 | 动态类型 | 静态类型 |'
      ].join('\n')
    );
    expect(html).toContain('class="md-table"');
    expect(html).toContain('<table>');
    expect(html).toContain('<th>对比</th>');
    expect(html).toContain('<td>动态类型</td>');
    expect(html).not.toContain('| --- |');
  });

  it('renders fenced code blocks with a language label and copy control', () => {
    const html = render(['```ts', 'const sum = (a: number) => a + 1;', '```'].join('\n'));
    expect(html).toContain('class="md-code"');
    expect(html).toContain('class="md-code__lang">ts</span>');
    expect(html).toContain('aria-label="复制代码"');
    expect(html).toContain('class="language-ts"');
    expect(html).toContain('const sum = (a: number) =&gt; a + 1;');
  });

  it('renders GFM strikethrough and task lists', () => {
    const html = render(['~~旧方案~~', '', '- [x] 已完成', '- [ ] 待处理'].join('\n'));
    expect(html).toContain('<del>旧方案</del>');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('checked=""');
  });

  it('keeps raw HTML escaped and strips unsafe links with GFM enabled', () => {
    const html = render(
      [
        '<script>window.__xss = 1</script>',
        '',
        '[click](javascript:alert(1))',
        '',
        '**safe** [link](https://example.com/docs)'
      ].join('\n')
    );
    expect(html).not.toContain('<script');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('&lt;script&gt;window.__xss = 1&lt;/script&gt;');
    expect(html).toContain('<strong>safe</strong>');
    expect(html).toContain('href="https://example.com/docs"');
  });
});
