import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { renderInlineTokens } from '../src/renderer/lib/inlineTokens';

function render(text: string, knownTokens: readonly string[] = []): string {
  return renderToStaticMarkup(createElement('div', null, ...renderInlineTokens(text, 'test', knownTokens)));
}

describe('renderer: inline tokens', () => {
  it('highlights inserted mention blocks containing spaces as one chip', () => {
    const token = '@C:\\Users\\JCraft\\Desktop\\新建 文本文档.txt';
    const html = render(`${token} 请总结`, [token]);
    expect(html).toContain(`<span class="token-chip">${token}</span>`);
    expect(html).not.toContain('<span class="token-chip">@C:\\Users\\JCraft\\Desktop\\新建</span>');
  });

  it('highlights slash commands and unix absolute mentions', () => {
    const html = render('/skill-name @/Users/me/file.txt');
    expect(html).toContain('<span class="token-chip">/skill-name</span>');
    expect(html).toContain('<span class="token-chip">@/Users/me/file.txt</span>');
  });

  it('trims trailing punctuation and ignores mid-word tokens', () => {
    const html = render('请看 @docs/plan.md， 以及 user@example.com');
    expect(html).toContain('<span class="token-chip">@docs/plan.md</span>');
    expect(html).not.toContain('example.com</span>');
  });

  it('only matches known tokens at a token boundary', () => {
    const html = render('x@task name', ['@task name']);
    expect(html).not.toContain('token-chip');
  });
});
