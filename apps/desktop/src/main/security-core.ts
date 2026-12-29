import { join, normalize, sep } from 'node:path';

export const SECURE_WEB_PREFERENCES = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webSecurity: true,
  webviewTag: false
} as const;

export interface SecurityPolicyOptions {
  isDev: boolean;
  rendererUrl?: string;
}

export function buildContentSecurityPolicy(options: SecurityPolicyOptions): string {
  if (options.isDev && options.rendererUrl) {
    const url = new URL(options.rendererUrl);
    const origin = url.origin;
    const wsOrigin = url.protocol === 'https:' ? `wss://${url.host}` : `ws://${url.host}`;
    return [
      "default-src 'self'",
      `script-src 'self' 'unsafe-inline' ${origin}`,
      `style-src 'self' 'unsafe-inline' ${origin}`,
      `img-src 'self' data: blob: ${origin}`,
      `font-src 'self' data: ${origin}`,
      `connect-src 'self' ${origin} ${wsOrigin}`,
      "media-src 'self'",
      "worker-src 'self' blob:",
      "frame-src 'self' blob: data:",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'"
    ].join('; ');
  }
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "media-src 'self'",
    "worker-src 'self' blob:",
    "frame-src 'self' blob: data:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'"
  ].join('; ');
}

export function resolveAppAssetPath(rendererDir: string, requestPathname: string): string | null {
  let pathname: string;
  try {
    pathname = decodeURIComponent(requestPathname);
  } catch {
    return null;
  }
  if (pathname.includes('\0')) return null;
  if (pathname === '/' || pathname === '') pathname = '/index.html';
  const root = normalize(rendererDir.endsWith(sep) ? rendererDir : rendererDir + sep);
  const candidate = normalize(join(root, pathname));
  if (!candidate.startsWith(root)) return null;
  return candidate;
}
