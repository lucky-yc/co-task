import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildContentSecurityPolicy,
  resolveAppAssetPath
} from '../../../apps/desktop/src/main/security-core.js';

const root = path.resolve(path.parse(process.cwd()).root, 'cotask-renderer');

describe('security: content security policy', () => {
  it('keeps production policy self-only with no unsafe scripts or remote origins', () => {
    const csp = buildContentSecurityPolicy({ isDev: false });
    const directives = new Map(
      csp.split('; ').map((directive) => {
        const [name, ...values] = directive.split(' ');
        return [name, values.join(' ')];
      })
    );
    expect(directives.get('default-src')).toBe("'self'");
    expect(directives.get('script-src')).toBe("'self'");
    expect(directives.get('object-src')).toBe("'none'");
    expect(directives.get('base-uri')).toBe("'none'");
    expect(directives.get('form-action')).toBe("'none'");
    expect(directives.get('frame-ancestors')).toBe("'none'");
    expect(directives.get('connect-src')).toBe("'self'");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).not.toMatch(/https?:\/\//);
    expect(csp).not.toMatch(/\bws:\/\//);
  });

  it('ignores rendererUrl when not in development mode', () => {
    const csp = buildContentSecurityPolicy({
      isDev: false,
      rendererUrl: 'http://localhost:5173'
    });
    expect(csp).not.toContain('localhost:5173');
    expect(csp).toBe(buildContentSecurityPolicy({ isDev: false }));
  });

  it('scopes development allowances to the configured renderer origin and websocket', () => {
    const httpCsp = buildContentSecurityPolicy({
      isDev: true,
      rendererUrl: 'http://localhost:5173/app'
    });
    expect(httpCsp).toContain("script-src 'self' 'unsafe-inline' http://localhost:5173");
    expect(httpCsp).toContain("connect-src 'self' http://localhost:5173 ws://localhost:5173");
    expect(httpCsp).not.toContain("'unsafe-eval'");
    expect(httpCsp).not.toContain('ws://localhost:5174');

    const httpsCsp = buildContentSecurityPolicy({
      isDev: true,
      rendererUrl: 'https://dev.cotask.test:8443/'
    });
    expect(httpsCsp).toContain("connect-src 'self' https://dev.cotask.test:8443 wss://dev.cotask.test:8443");
    expect(httpsCsp).not.toContain('ws://');
  });
});

describe('security: custom protocol asset resolution', () => {
  it('resolves normal assets inside the renderer directory', () => {
    expect(resolveAppAssetPath(root, '/index.html')).toBe(path.join(root, 'index.html'));
    expect(resolveAppAssetPath(root, '/')).toBe(path.join(root, 'index.html'));
    expect(resolveAppAssetPath(root, '')).toBe(path.join(root, 'index.html'));
    expect(resolveAppAssetPath(root, '/assets/main.js')).toBe(path.join(root, 'assets', 'main.js'));
  });

  it('rejects traversal, encoded traversal, sibling-prefix paths, null bytes and bad escapes', () => {
    expect(resolveAppAssetPath(root, '/../secret.txt')).toBeNull();
    expect(resolveAppAssetPath(root, '/../../secret.txt')).toBeNull();
    expect(resolveAppAssetPath(root, '/%2e%2e/secret.txt')).toBeNull();
    expect(resolveAppAssetPath(root, '/%2E%2E%2Fsecret.txt')).toBeNull();
    expect(resolveAppAssetPath(root, '/..%2f..%2fsecret.txt')).toBeNull();
    expect(resolveAppAssetPath(root, '/../cotask-renderer-evil/secret.txt')).toBeNull();
    expect(resolveAppAssetPath(root, '/%2e%2e/cotask-renderer-evil/secret.txt')).toBeNull();
    expect(resolveAppAssetPath(root, '/index.html%00.png')).toBeNull();
    expect(resolveAppAssetPath(root, '/%E0%A4%A')).toBeNull();
  });
});
