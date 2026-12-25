import { z } from 'zod';
import { appearancePatchSchema, appearanceStateSchema } from './appearance.js';
import type { IpcErrorPayload } from './errors.js';

export const IPC_CHANNELS = {
  appearanceGet: 'appearance:get',
  appearanceSet: 'appearance:set',
  appearanceChanged: 'appearance:changed',
  systemGetStatus: 'system:get-status'
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];

export const DB_STATUSES = ['ready', 'readonly', 'unavailable'] as const;
export type DbStatus = (typeof DB_STATUSES)[number];

export const systemStatusSchema = z
  .object({
    status: z.enum(DB_STATUSES),
    readonly: z.boolean(),
    message: z.string().nullable()
  })
  .strict();

export type SystemStatus = z.infer<typeof systemStatusSchema>;

export const IPC_CONTRACTS = {
  [IPC_CHANNELS.appearanceGet]: { input: z.undefined(), output: appearanceStateSchema },
  [IPC_CHANNELS.appearanceSet]: { input: appearancePatchSchema, output: appearanceStateSchema },
  [IPC_CHANNELS.systemGetStatus]: { input: z.undefined(), output: systemStatusSchema }
} as const;

export type IpcInvokeChannel = keyof typeof IPC_CONTRACTS;
export type IpcInput<C extends IpcInvokeChannel> = z.input<(typeof IPC_CONTRACTS)[C]['input']>;
export type IpcOutput<C extends IpcInvokeChannel> = z.output<(typeof IPC_CONTRACTS)[C]['output']>;

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: IpcErrorPayload };

export function isIpcInvokeChannel(channel: string): channel is IpcInvokeChannel {
  return Object.prototype.hasOwnProperty.call(IPC_CONTRACTS, channel);
}
