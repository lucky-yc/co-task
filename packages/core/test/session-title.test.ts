import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SESSION_TITLE,
  SESSION_TITLE_MAX_LENGTH,
  deriveSessionTitle,
  isPlaceholderSessionTitle
} from '../src/index.js';

describe('core: session title derivation', () => {
  it('keeps short prompts intact and strips polite request prefixes', () => {
    expect(SESSION_TITLE_MAX_LENGTH).toBe(15);
    expect(deriveSessionTitle('请帮我整理会议纪要')).toBe('整理会议纪要');
    expect(deriveSessionTitle('麻烦看看登录页空白问题')).toBe('看看登录页空白问题');
  });

  it('truncates long prompts to at most 15 code points including the ellipsis', () => {
    const title = deriveSessionTitle('请帮我把登录页面的空白问题排查一下并补上回归测试用例');
    expect(Array.from(title).length).toBeLessThanOrEqual(15);
    expect(title.endsWith('…')).toBe(true);
    expect(Array.from(deriveSessionTitle('a'.repeat(100), 5)).length).toBe(5);
  });

  it('cleans markdown, urls, line breaks and trailing punctuation', () => {
    expect(deriveSessionTitle('## 修复登录 bug\n并补测试')).toBe('修复登录 bug 并补测试');
    expect(deriveSessionTitle('[发布说明](https://example.com) 请整理一下！')).toBe('发布说明 请整理一下');
    expect(deriveSessionTitle('https://example.com/only-url')).toBe(DEFAULT_SESSION_TITLE);
    expect(deriveSessionTitle('```\nconst a = 1;\n```')).toBe(DEFAULT_SESSION_TITLE);
  });

  it('falls back when nothing usable remains and detects placeholder titles', () => {
    expect(deriveSessionTitle('   \n  ')).toBe(DEFAULT_SESSION_TITLE);
    expect(deriveSessionTitle('。。。')).toBe(DEFAULT_SESSION_TITLE);
    expect(isPlaceholderSessionTitle('')).toBe(true);
    expect(isPlaceholderSessionTitle(null)).toBe(true);
    expect(isPlaceholderSessionTitle('新会话')).toBe(true);
    expect(isPlaceholderSessionTitle('新会话 · 本地 Mock')).toBe(true);
    expect(isPlaceholderSessionTitle('整理会议纪要')).toBe(false);
  });
});
