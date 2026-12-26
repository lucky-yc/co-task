import { readFile } from 'node:fs/promises';
import { protocol } from 'electron';
import { resolveAppAssetPath } from './security-core';

export const APP_SCHEME = 'cotask';
export const APP_ORIGIN = 'cotask://app';

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: false,
      stream: true
    }
  }
]);

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm'
};

function contentTypeFor(filePath: string): string {
  const dot = filePath.lastIndexOf('.');
  if (dot === -1) return 'application/octet-stream';
  return MIME_TYPES[filePath.slice(dot).toLowerCase()] ?? 'application/octet-stream';
}

export { resolveAppAssetPath };

export function registerAppProtocol(rendererDir: string): void {
  protocol.handle(APP_SCHEME, async (request) => {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return new Response('Bad request', { status: 400 });
    }
    if (url.host !== 'app') {
      return new Response('Not found', { status: 404 });
    }
    const filePath = resolveAppAssetPath(rendererDir, url.pathname);
    if (!filePath) {
      return new Response('Forbidden', { status: 403 });
    }
    try {
      const data = await readFile(filePath);
      return new Response(new Uint8Array(data), {
        status: 200,
        headers: {
          'content-type': contentTypeFor(filePath),
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff'
        }
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}
