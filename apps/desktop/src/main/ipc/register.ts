import { ipcMain, BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import {
  AppError,
  IPC_CHANNELS,
  IPC_CONTRACTS,
  serializeAppError,
  type AppearanceState,
  type IpcInvokeChannel,
  type IpcResult
} from '@cotast/core';
import { createIpcRouter, type IpcHandlers } from './router';
import { isTrustedSenderFrame } from './trust';

export interface RegisterIpcOptions {
  devRendererUrl?: string;
  handlers: IpcHandlers;
  onInternalError?: (info: { channel: string; error: unknown }) => void;
}

function isTrustedEvent(event: IpcMainInvokeEvent, devRendererUrl?: string): boolean {
  const frame = event.senderFrame;
  if (!frame) {
    return false;
  }
  if (frame !== event.sender.mainFrame) {
    return false;
  }
  return isTrustedSenderFrame(frame, { devRendererUrl });
}

export function registerIpcHandlers(options: RegisterIpcOptions): () => void {
  const router = createIpcRouter(options.handlers, {
    ...(options.onInternalError ? { onInternalError: options.onInternalError } : {})
  });
  const channels = Object.keys(IPC_CONTRACTS) as IpcInvokeChannel[];
  for (const channel of channels) {
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, input: unknown): Promise<IpcResult<unknown>> => {
      if (!isTrustedEvent(event, options.devRendererUrl)) {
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

export function broadcastAppearance(state: AppearanceState): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.appearanceChanged, state);
    }
  }
}
