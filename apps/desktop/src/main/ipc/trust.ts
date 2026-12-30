import { IPC_CHANNELS } from '@cotask/core';

export interface TrustedSenderOptions {
  devRendererUrl?: string;
}

export interface TrustedFrameLike {
  url: string;
  parent: unknown;
}

const APP_FRAME_PATHS = new Set(['/index.html', '/widget.html']);

const MAIN_WINDOW_ONLY_CHANNELS = new Set<string>([
  IPC_CHANNELS.onboardingGet,
  IPC_CHANNELS.onboardingComplete,
  IPC_CHANNELS.systemGetUpdatePreferences,
  IPC_CHANNELS.systemSetUpdatePreferences,
  IPC_CHANNELS.systemCheckUpdate,
  IPC_CHANNELS.systemDownloadUpdate,
  IPC_CHANNELS.systemInstallUpdate,
  IPC_CHANNELS.windowCloseRespond,
  IPC_CHANNELS.agentsCreate,
  IPC_CHANNELS.agentsModels,
  IPC_CHANNELS.agentsCommands,
  IPC_CHANNELS.filesListWorkspace,
  IPC_CHANNELS.filesPick,
  IPC_CHANNELS.filesOpen,
  IPC_CHANNELS.sessionsUpdate,
  IPC_CHANNELS.sessionsEditResend,
  IPC_CHANNELS.sessionsDiscover,
  IPC_CHANNELS.sessionsImport,
  IPC_CHANNELS.sessionsImportRuns,
  IPC_CHANNELS.sessionsCancelImport,
  IPC_CHANNELS.sessionsRemoveImported,
  IPC_CHANNELS.sessionsContinue,
  IPC_CHANNELS.sessionsManualImport,
  IPC_CHANNELS.sessionsGenerateContextPack,
  IPC_CHANNELS.sessionsStartWithContextPack,
  IPC_CHANNELS.usageGetSummary,
  IPC_CHANNELS.usageExportCsv,
  IPC_CHANNELS.usagePricesList,
  IPC_CHANNELS.usagePricesUpsert,
  IPC_CHANNELS.usagePricesRemove,
  IPC_CHANNELS.usagePricesAddSamples,
  IPC_CHANNELS.usagePricesExport,
  IPC_CHANNELS.usagePricesImport,
  IPC_CHANNELS.usageClear,
  IPC_CHANNELS.usageGetSettings,
  IPC_CHANNELS.usageUpdateSettings,
  IPC_CHANNELS.sourcesZentaoLogin,
  IPC_CHANNELS.externalAgentsList,
  IPC_CHANNELS.externalAgentsDetect,
  IPC_CHANNELS.externalAgentsCheckUpdates,
  IPC_CHANNELS.externalAgentsSetEnabled,
  IPC_CHANNELS.externalAgentsSetExecutablePath,
  IPC_CHANNELS.externalAgentsResetExecutablePath,
  IPC_CHANNELS.externalAgentsVerify,
  IPC_CHANNELS.externalAgentsListModels,
  IPC_CHANNELS.externalAgentsGetQuotas,
  IPC_CHANNELS.externalAgentsGetRuntimeSettings,
  IPC_CHANNELS.externalAgentsSetRuntimeSettings,
  IPC_CHANNELS.externalAgentsCheckLogin,
  IPC_CHANNELS.externalAgentsStartLogin,
  IPC_CHANNELS.externalAgentsCancelLogin,
  IPC_CHANNELS.externalAgentsGetLoginState,
  IPC_CHANNELS.externalAgentsLogout,
  IPC_CHANNELS.externalAgentsOpenLoginUrl
]);

const WIDGET_ALLOWED_CHANNELS = new Set<string>([
  IPC_CHANNELS.appearanceGet,
  IPC_CHANNELS.appearanceSet,
  IPC_CHANNELS.tasksList,
  IPC_CHANNELS.tasksTransition,
  IPC_CHANNELS.agentsList,
  IPC_CHANNELS.draftParse,
  IPC_CHANNELS.draftCreateTask
]);

export function isWidgetAllowedChannel(channel: string): boolean {
  return WIDGET_ALLOWED_CHANNELS.has(channel);
}

export function isMainWindowOnlyChannel(channel: string): boolean {
  return MAIN_WINDOW_ONLY_CHANNELS.has(channel);
}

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
  if (url.protocol === 'cotask:' && url.host === 'app') {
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

function normalizedPath(pathname: string): string {
  if (pathname.length <= 1) return '/';
  const trimmed = pathname.replace(/\/+$/, '');
  return trimmed.length === 0 ? '/' : trimmed;
}

function devWidgetPathname(base: URL): string {
  const mainPath = normalizedPath(base.pathname);
  const basePath = mainPath === '/' ? '/' : `${mainPath}/`;
  return normalizedPath(new URL('widget.html', `${base.origin}${basePath}`).pathname);
}

export function isMainWindowSenderUrl(rawUrl: string, options: TrustedSenderOptions = {}): boolean {
  if (!isTrustedSenderUrl(rawUrl, options)) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol === 'cotask:') {
    return url.host === 'app' && url.pathname === '/index.html';
  }
  const devOrigin = devOriginFromRendererUrl(options.devRendererUrl);
  if (devOrigin === null || url.origin !== devOrigin || !options.devRendererUrl) {
    return false;
  }
  try {
    const base = new URL(options.devRendererUrl);
    const mainPath = normalizedPath(base.pathname);
    const widgetPath = devWidgetPathname(base);
    const actual = normalizedPath(url.pathname);
    return actual === mainPath && actual !== widgetPath;
  } catch {
    return false;
  }
}

export function isMainWindowSenderFrame(
  frame: TrustedFrameLike | null | undefined,
  options: TrustedSenderOptions = {}
): boolean {
  if (!frame || !isTrustedSenderFrame(frame, options)) {
    return false;
  }
  return isMainWindowSenderUrl(frame.url, options);
}

export function isWidgetSenderUrl(rawUrl: string, options: TrustedSenderOptions = {}): boolean {
  if (!isTrustedSenderUrl(rawUrl, options)) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol === 'cotask:') {
    return url.host === 'app' && url.pathname === '/widget.html';
  }
  const devOrigin = devOriginFromRendererUrl(options.devRendererUrl);
  if (devOrigin === null || url.origin !== devOrigin || !options.devRendererUrl) {
    return false;
  }
  try {
    const base = new URL(options.devRendererUrl);
    const widgetPath = devWidgetPathname(base);
    return normalizedPath(url.pathname) === widgetPath;
  } catch {
    return false;
  }
}

export function isWidgetSenderFrame(
  frame: TrustedFrameLike | null | undefined,
  options: TrustedSenderOptions = {}
): boolean {
  if (!frame || !isTrustedSenderFrame(frame, options)) {
    return false;
  }
  return isWidgetSenderUrl(frame.url, options);
}

export function isChannelAllowedForFrame(
  channel: string,
  frame: TrustedFrameLike | null | undefined,
  options: TrustedSenderOptions = {}
): boolean {
  if (!isTrustedSenderFrame(frame, options)) {
    return false;
  }
  if (isWidgetSenderFrame(frame, options)) {
    return isWidgetAllowedChannel(channel);
  }
  return isMainWindowSenderFrame(frame, options);
}
