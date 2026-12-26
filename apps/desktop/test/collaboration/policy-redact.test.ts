import { describe, expect, it } from 'vitest';
import { decideToolAction } from '../../src/main/services/collaboration/policy';
import { REDACTED, redactRecord, redactSensitive, redactText, summarizeParams } from '../../src/main/services/collaboration/redact';

describe('permission policy matrix', () => {
  it('read_only allows reads and denies writes, terminal and outside paths', () => {
    expect(decideToolAction('read_only', 'read', 'workspace')).toBe('allow');
    expect(decideToolAction('read_only', 'write', 'workspace')).toBe('deny');
    expect(decideToolAction('read_only', 'terminal', 'workspace')).toBe('deny');
    expect(decideToolAction('read_only', 'read', 'outside')).toBe('deny');
    expect(decideToolAction('read_only', 'read', 'allowed_root')).toBe('allow');
  });

  it('ask allows reads and confirms writes, terminal and outside', () => {
    expect(decideToolAction('ask', 'read', 'workspace')).toBe('allow');
    expect(decideToolAction('ask', 'write', 'workspace')).toBe('confirm');
    expect(decideToolAction('ask', 'terminal', 'workspace')).toBe('confirm');
    expect(decideToolAction('ask', 'read', 'outside')).toBe('confirm');
  });

  it('auto_edit auto-allows writes but confirms terminal and outside', () => {
    expect(decideToolAction('auto_edit', 'write', 'workspace')).toBe('allow');
    expect(decideToolAction('auto_edit', 'terminal', 'allowed_root')).toBe('confirm');
    expect(decideToolAction('auto_edit', 'write', 'outside')).toBe('confirm');
  });

  it('full_access allows in-root actions and still confirms outside paths', () => {
    expect(decideToolAction('full_access', 'read', 'workspace')).toBe('allow');
    expect(decideToolAction('full_access', 'write', 'workspace')).toBe('allow');
    expect(decideToolAction('full_access', 'terminal', 'allowed_root')).toBe('allow');
    expect(decideToolAction('full_access', 'write', 'outside')).toBe('confirm');
  });
});

describe('redaction', () => {
  it('redacts sensitive keys, bearer tokens and inline secrets', () => {
    const redacted = redactRecord({
      title: 'ok',
      token: 'abc',
      nested: { api_key: 'k', safe: 1 },
      text: 'authorization: Bearer abc.def password=hunter2'
    });
    expect(redacted['title']).toBe('ok');
    expect(redacted['token']).toBe(REDACTED);
    expect((redacted['nested'] as Record<string, unknown>)['api_key']).toBe(REDACTED);
    expect((redacted['nested'] as Record<string, unknown>)['safe']).toBe(1);
    expect(String(redacted['text'])).not.toContain('abc.def');
    expect(String(redacted['text'])).not.toContain('hunter2');
    expect(redactText('x-cotask-session-token: deadbeef')).not.toContain('deadbeef');
    expect(redactSensitive(['secret-token=1'])[0]).not.toContain('secret-token=1');
  });

  it('summarizes params without leaking secrets', () => {
    const summary = summarizeParams('task_create', { title: '写周报', description: 'x'.repeat(500), token: 'hidden' });
    expect(summary).toContain('task_create');
    expect(summary).toContain('写周报');
    expect(summary).not.toContain('hidden');
    expect(summary.length).toBeLessThanOrEqual(240);
  });
});
