import { ipcMain, BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import {
  AppError,
  IPC_CHANNELS,
  IPC_CONTRACTS,
  serializeAppError,
  type AppearanceState,
  type ExternalAgentLoginState,
  type IpcInvokeChannel,
  type IpcResult,
  type SessionEventEnvelope,
  type UpdateEvent,
  type WorkspaceChangeScope,
  type WorkspaceChangedEvent
} from '@cotask/core';
import { createIpcRouter, type IpcHandlers } from './router';
import { isChannelAllowedForFrame } from './trust';

export interface RegisterIpcOptions {
  devRendererUrl?: string;
  handlers: IpcHandlers;
  onInternalError?: (info: { channel: string; error: unknown }) => void;
}

function isTrustedEvent(
  event: IpcMainInvokeEvent,
  channel: string,
  devRendererUrl?: string
): boolean {
  const frame = event.senderFrame;
  if (!frame) {
    return false;
  }
  if (frame !== event.sender.mainFrame) {
    return false;
  }
  return isChannelAllowedForFrame(
    channel,
    frame,
    devRendererUrl !== undefined ? { devRendererUrl } : {}
  );
}

export function registerIpcHandlers(options: RegisterIpcOptions): () => void {
  const router = createIpcRouter(options.handlers, {
    ...(options.onInternalError ? { onInternalError: options.onInternalError } : {})
  });
  const channels = Object.keys(IPC_CONTRACTS) as IpcInvokeChannel[];
  for (const channel of channels) {
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, input: unknown): Promise<IpcResult<unknown>> => {
      if (!isTrustedEvent(event, channel, options.devRendererUrl)) {
        return {
          ok: false,
          error: serializeAppError(new AppError('UNTRUSTED_SENDER', '拒绝来自不可信来源的请求'))
        };
      }
      return router.invoke(channel, input);
    });
  }
  return () => {
    for (const channel of channels) {
      ipcMain.removeHandler(channel);
    }
  };
}

function broadcastToWindows(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

export function broadcastAppearance(state: AppearanceState): void {
  broadcastToWindows(IPC_CHANNELS.appearanceChanged, state);
}

export function broadcastSessionEvent(envelope: SessionEventEnvelope): void {
  broadcastToWindows(IPC_CHANNELS.sessionEvent, envelope);
}

export function broadcastWorkspaceChanged(scopes: WorkspaceChangeScope[]): void {
  if (scopes.length === 0) return;
  const event: WorkspaceChangedEvent = { scopes };
  broadcastToWindows(IPC_CHANNELS.workspaceChanged, event);
}

export function broadcastExternalAgentLoginEvent(state: ExternalAgentLoginState): void {
  broadcastToWindows(IPC_CHANNELS.externalAgentsLoginEvent, state);
}

export function broadcastUpdateEvent(event: UpdateEvent): void {
  broadcastToWindows(IPC_CHANNELS.systemUpdateEvent, event);
}
