import type { Session } from 'electron';
import { app } from 'electron';
import { APP_ORIGIN } from './protocol';

import { buildContentSecurityPolicy, type SecurityPolicyOptions } from './security-core';

export { buildContentSecurityPolicy };
export type { SecurityPolicyOptions };

export function installSecurityPolicy(session: Session, options: SecurityPolicyOptions): void {
  const csp = buildContentSecurityPolicy(options);
  session.webRequest.onHeadersReceived((details, callback) => {
    const headers: Record<string, string[]> = { ...(details.responseHeaders ?? {}) };
    headers['Content-Security-Policy'] = [csp];
    callback({ responseHeaders: headers });
  });
  session.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
  session.setPermissionCheckHandler(() => false);
}

export function installNavigationGuards(devRendererUrl?: string): void {
  let devOrigin: string | null = null;
  if (devRendererUrl) {
    try {
      devOrigin = new URL(devRendererUrl).origin;
    } catch {
      devOrigin = null;
    }
  }

  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => {
      event.preventDefault();
    });

    const guard = (event: Electron.Event, url: string): void => {
      try {
        const target = new URL(url);
        if (target.protocol === 'cotask:' && target.host === 'app') return;
        if (devOrigin && target.origin === devOrigin) return;
      } catch {
        // fall through to block malformed URLs
      }
      event.preventDefault();
    };

    contents.on('will-navigate', (event, url) => guard(event, url));
    contents.on('will-redirect', (event, url) => guard(event, url));
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });
}

export { APP_ORIGIN };
