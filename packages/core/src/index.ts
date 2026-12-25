export const APP_NAME = 'CoTast' as const;

export const TASK_STATUSES = [
  'todo',
  'in_progress',
  'waiting_acceptance',
  'done',
  'canceled'
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export {
  AppError,
  APP_ERROR_CODES,
  INTERNAL_ERROR_MESSAGE,
  isAppError,
  serializeAppError,
  toAppError,
  type AppErrorCode,
  type AppErrorOptions,
  type IpcErrorPayload
} from './errors.js';

export {
  ACCENTS,
  appearancePatchSchema,
  appearanceStateSchema,
  DEFAULT_APPEARANCE,
  parseAppearance,
  patchAppearance,
  THEME_MODES,
  type Accent,
  type AppearancePatch,
  type AppearanceState,
  type ThemeMode
} from './appearance.js';

export {
  DB_STATUSES,
  IPC_CHANNELS,
  IPC_CONTRACTS,
  isIpcInvokeChannel,
  systemStatusSchema,
  type DbStatus,
  type IpcChannel,
  type IpcInput,
  type IpcInvokeChannel,
  type IpcOutput,
  type IpcResult,
  type SystemStatus
} from './ipc.js';

export { isUuidV7, isoNow, uuidv7, UUIDV7_PATTERN } from './ids.js';

export {
  permissionRequestProjectionId,
  parseSessionEventEnvelope,
  parseSessionEventInput,
  reduceSessionEvents,
  SESSION_EVENT_ORIGINS,
  SESSION_EVENT_SCHEMA_VERSION,
  SESSION_EVENT_TYPES,
  sessionEventEnvelopeSchema,
  sessionEventInputSchema,
  sessionEventOriginSchema,
  sessionEventPayloadSchemas,
  sessionEventTypeSchema,
  TRANSCRIPT_ITEM_KINDS,
  transcriptItemId,
  type PermissionOption,
  type PermissionRequestProjection,
  type SessionEventEnvelope,
  type SessionEventInput,
  type SessionEventOrigin,
  type SessionEventPayloads,
  type SessionEventType,
  type SessionInfoProjection,
  type SessionProjectionState,
  type SessionUsageProjection,
  type TranscriptItemKind,
  type TranscriptItemProjection
} from './session-events.js';
