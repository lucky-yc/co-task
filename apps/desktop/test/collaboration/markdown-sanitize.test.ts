import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import { describe, expect, it } from 'vitest';

describe('renderer markdown sanitization for untrusted replay content', () => {
  it('renders raw HTML as escaped text and strips unsafe link protocols', () => {
    const markdown = [
      '<script>window.__xss = 1</script>',
      '',
      '<img src=x onerror="window.__xss=2">',
      '',
      '[click](javascript:alert(1))',
      '',
      '[data](data:text/html;base64,PHNjcmlwdD4=)',
      '',
      '**safe** [link](https://example.com/docs)'
    ].join('\n');
    const html = renderToStaticMarkup(createElement(ReactMarkdown, null, markdown));
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;window.__xss = 1&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=&quot;window.__xss=2&quot;&gt;');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('data:text/html');
    expect(html).toContain('<a href="">click</a>');
    expect(html).toContain('<a href="">data</a>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('<strong>safe</strong>');
    expect(html).toContain('href="https://example.com/docs"');
  });
});
