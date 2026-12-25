export interface TrustedSenderOptions {
  devRendererUrl?: string;
}

export interface TrustedFrameLike {
  url: string;
  parent: unknown;
}

const APP_FRAME_PATHS = new Set(['/index.html', '/widget.html']);

export function devOriginFromRendererUrl(rendererUrl?: string): string | null {
  if (!rendererUrl) {
    return null;
  }
  try {
    const url = new URL(rendererUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

export function isTrustedSenderUrl(rawUrl: string, options: TrustedSenderOptions = {}): boolean {
  if (!rawUrl) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol === 'cotast:' && url.host === 'app') {
    return APP_FRAME_PATHS.has(url.pathname);
  }
  const devOrigin = devOriginFromRendererUrl(options.devRendererUrl);
  return devOrigin !== null && url.origin === devOrigin;
}

export function isTrustedSenderFrame(
  frame: TrustedFrameLike | null | undefined,
  options: TrustedSenderOptions = {}
): boolean {
  if (!frame) {
    return false;
  }
  return frame.parent === null && isTrustedSenderUrl(frame.url, options);
}
