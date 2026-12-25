/**
 * Capability matrix for the mock ACP agent profiles.
 *
 * Shapes follow `@agentclientprotocol/sdk` 2.16.1 stable v1 schema types
 * (`AgentCapabilities` / `SessionCapabilities` / `PromptCapabilities` /
 * `McpCapabilities`). The mock deliberately does NOT import the SDK.
 */
export const PROFILE_NAMES = Object.freeze([
  'full',
  'list-only',
  'load-only',
  'resume-only',
  'unsupported'
]);

export const DEFAULT_PROFILE = 'full';

/**
 * Capabilities advertised in `initialize` per profile.
 *
 * - `full`: loadSession + list/resume/close + prompt/mcp capabilities
 * - `list-only`: only `sessionCapabilities.list`
 * - `load-only`: only top-level `loadSession`
 * - `resume-only`: only `sessionCapabilities.resume`
 * - `unsupported`: no optional capabilities at all
 */
const CAPABILITIES = Object.freeze({
  full: {
    loadSession: true,
    promptCapabilities: { image: true, audio: false, embeddedContext: true },
    mcpCapabilities: { http: true, sse: false },
    sessionCapabilities: { list: {}, resume: {}, close: {} }
  },
  'list-only': {
    sessionCapabilities: { list: {} }
  },
  'load-only': {
    loadSession: true
  },
  'resume-only': {
    sessionCapabilities: { resume: {} }
  },
  unsupported: {}
});

/**
 * Session sync methods gated by profile capabilities.
 * Methods not listed here (initialize, session/new, session/prompt,
 * session/cancel) are baseline ACP and always available.
 */
const GATED_METHODS = Object.freeze({
  'session/list': Object.freeze(['full', 'list-only']),
  'session/load': Object.freeze(['full', 'load-only']),
  'session/resume': Object.freeze(['full', 'resume-only']),
  'session/close': Object.freeze(['full'])
});

export function isProfileName(value) {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(CAPABILITIES, value);
}

export function capabilitiesFor(profile) {
  if (!isProfileName(profile)) {
    throw new Error(`Unknown profile: ${String(profile)}`);
  }
  return structuredClone(CAPABILITIES[profile]);
}

/**
 * Returns true when the profile advertises the capability for the given
 * session sync method. Non-gated methods always return true.
 */
export function isMethodAllowed(profile, method) {
  if (!Object.prototype.hasOwnProperty.call(GATED_METHODS, method)) {
    return true;
  }
  return GATED_METHODS[method].includes(profile);
}

export function allowedProfilesFor(method) {
  return GATED_METHODS[method] ?? null;
}
