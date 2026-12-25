export {
  DEFAULT_LOCK_TTL_MS,
  IMPORT_CONTRACT_VERSION,
  IMPORT_LIMITS,
  KNOWN_SESSION_UPDATES,
  REPLAY_EVENT_KINDS,
  REPLAY_HASH_PREFIX,
  type ImportLimits,
  type ImportReplayInput,
  type ImportReplayResult,
  type ImportReplayStatus,
  type ImportRunRow,
  type ImportRunStatus,
  type ImportSessionInput,
  type KnownSessionUpdate,
  type NormalizedReplayEvent,
  type ReplayEvent,
  type ReplayEventKind,
  type ReplayStageSummary,
  type ReplayUpdate,
  type SessionEventRow,
  type SessionReplayImporterOptions,
  type SessionRow,
  type StagedReplayEvent
} from './types.js';

export {
  ImportError,
  ImportInProgressError,
  type ImportErrorCode,
  type ImportErrorOptions
} from './errors.js';

export {
  isKnownSessionUpdate,
  normalizeReplayEvent
} from './events.js';

export { IMPORT_SCHEMA_SQL, ensureImportSchema } from './schema.js';

export {
  IMPORT_CONCURRENCY,
  REPLAY_TIMEOUT_MS,
  SESSION_DISCOVERY_LIMITS,
  SESSION_SYNC_CAPABILITY_HINTS,
  SESSION_SYNC_CAPABILITY_LABELS,
  SESSION_SYNC_CAPABILITY_STATES,
  resolveSessionSyncCapability,
  type SessionSyncCapabilityInput,
  type SessionSyncCapabilityState,
  type SessionSyncCapabilitySummary
} from './capabilities.js';

export {
  normalizeDiscoveredSessions,
  type DiscoveredSessionCandidate,
  type DiscoveredSessionInput,
  type DiscoveryBatch,
  type NormalizeDiscoveredSessionsOptions
} from './discovery.js';

export {
  deriveReplayEventId,
  replaySnapshotDigest,
  ReplayCollector,
  type ReplayCollectorOptions,
  type ReplayCollectorOutcome,
  type ReplayCollectorSummary,
  type ReplayConflict
} from './replay.js';

export {
  ImportLockTable,
  sessionImportLockKey,
  type ImportLockLease,
  type ImportLockTableOptions,
  type SessionImportLockScope
} from './lock.js';

export { SessionReplayImporter } from './importer.js';
