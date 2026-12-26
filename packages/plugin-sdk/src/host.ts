import { lookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingMessage, type RequestOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import type { Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import {
  InboxItemSchema,
  PluginError,
  RateLimitInfoSchema,
  assertDataSourcePlugin,
  dedupeKey,
  formatZodError,
  toInboxError,
  validateDataSourceManifest,
  type DataSourceManifest,
  type InboxItem,
  type PluginLogger,
  type PullOptions,
  type PullResult,
  type RateLimitInfo,
  type TestConnectionResult
} from './contracts.js';
import type { DataSourcePlugin } from './contracts.js';

export const DEFAULT_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
export const MAX_REDIRECTS = 3;
export const MAX_PAGES_PER_SYNC = 50;
export const DEFAULT_MAX_REQUESTS_PER_SECOND = 20;

// ---------------------------------------------------------------------------
// Egress guard: allowlist + URL / DNS / IP validation
// ---------------------------------------------------------------------------

export interface EgressGuardOptions {
  manifest: DataSourceManifest;
  config: Record<string, unknown>;
  /**
   * TEST-ONLY. Relaxes the loopback block (127.0.0.0/8, ::1, localhost) so
   * tests can use local mock servers. Never enable this in production config.
   * Every other blocked range (private, link-local, metadata, etc.) stays blocked.
   */
  allowLoopbackForTests?: boolean;
  /**
   * Explicit host/user opt-in for trusted local endpoints (local mock or
   * self-hosted services). Relaxes loopback/localhost only; private, link-local
   * and metadata ranges remain blocked.
   */
  allowLoopback?: boolean;
  /**
   * Explicit host/user opt-in for trusted RFC1918 private endpoints (10/8,
   * 172.16/12, 192.168/16). Loopback remains controlled by `allowLoopback`.
   * Link-local/metadata, CGNAT, ULA, multicast and reserved ranges stay blocked.
   */
  allowPrivateNetwork?: boolean;
  /** Forces every request (including redirect hops) to HTTP GET only. */
  readOnlyOnly?: boolean;
  /** Rejects any redirect response instead of following it. */
  rejectRedirects?: boolean;
  /** Per-request timeout in milliseconds (default 15 000). */
  timeoutMs?: number;
  /** Outbound request budget per second (token bucket, default 20). */
  maxRequestsPerSecond?: number;
  /** Response body size limit in bytes (default 5 MiB). */
  maxResponseBytes?: number;
  /**
   * TEST-ONLY. Overrides the DNS resolver used to resolve and validate hosts.
   * The resolved address is pinned for the actual TCP connection, so a resolver
   * that changes its answer between calls cannot redirect the connection.
   */
  resolveHostForTests?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
}

export interface EgressGuard {
  /** Egress-guarded fetch. Validates every request URL and every redirect hop. */
  fetch: typeof fetch;
  /**
   * Synchronous static validation (scheme, credentials, allowlist, IP literal
   * and loopback hostname). `fetch` additionally resolves DNS for every hop.
   */
  assertUrl(url: string): URL;
}

interface AllowRule {
  scheme?: 'http' | 'https';
  /** Lowercase host without brackets; wildcard rules store the suffix after `*.`. */
  host: string;
  /** Required port; `undefined` means any port. */
  port?: number;
  wildcard: boolean;
}

type IpBlockReason = 'loopback' | 'link_local' | 'private' | 'unspecified' | 'multicast' | 'reserved';

const CONFIG_REF_PATTERN = /\$config\.([A-Za-z_][A-Za-z0-9_]*)/g;

function resolveEgressPatterns(manifest: DataSourceManifest, config: Record<string, unknown>): string[] {
  const resolved: string[] = [];
  for (const raw of manifest.permissions.network) {
    let unresolved = false;
    const replaced = raw.replace(CONFIG_REF_PATTERN, (_match: string, key: string) => {
      const value = config[key];
      if (typeof value === 'string' && value.trim() !== '') return value.trim();
      unresolved = true;
      return '';
    });
    if (unresolved) continue;
    const pattern = replaced.trim();
    if (pattern !== '') resolved.push(pattern);
  }
  return resolved;
}

function normalizeHostname(hostname: string): string {
  let host = hostname.trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  while (host.endsWith('.')) host = host.slice(0, -1);
  return host;
}

function parseAllowRule(pattern: string): AllowRule | undefined {
  const trimmed = pattern.trim();
  if (trimmed === '') return undefined;

  const buildHostRule = (
    rawHost: string,
    scheme?: 'http' | 'https',
    port?: number
  ): AllowRule | undefined => {
    const host = normalizeHostname(rawHost);
    if (host === '' || host.includes('@') || host.includes('/') || host.includes(' ')) return undefined;
    const wildcard = host.startsWith('*.');
    const base = wildcard ? host.slice(2) : host;
    if (base === '' || base.includes('*')) return undefined;
    if (wildcard && isIP(base) !== 0) return undefined;
    return { scheme, host: base, port, wildcard };
  };

  if (trimmed.includes('://')) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      return undefined;
    }
    const scheme = url.protocol === 'https:' ? 'https' : url.protocol === 'http:' ? 'http' : undefined;
    if (scheme === undefined) return undefined;
    if (url.username !== '' || url.password !== '') return undefined;
    const port = url.port !== '' ? Number(url.port) : scheme === 'https' ? 443 : 80;
    return buildHostRule(url.hostname, scheme, port);
  }

  // Bare host pattern: `example.com`, `*.example.com`, `example.com:8443`, `[::1]:8443`
  let hostPart = trimmed;
  let port: number | undefined;
  const portMatch = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(trimmed);
  if (portMatch) {
    hostPart = portMatch[1] ?? '';
    port = Number(portMatch[2]);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return undefined;
  }
  return buildHostRule(hostPart, undefined, port);
}

function hostMatchesRule(rule: AllowRule, host: string): boolean {
  if (rule.wildcard) {
    return host.length > rule.host.length && host.endsWith(`.${rule.host}`);
  }
  return host === rule.host;
}

function effectivePort(url: URL, scheme: 'http' | 'https'): number {
  if (url.port !== '') return Number(url.port);
  return scheme === 'https' ? 443 : 80;
}

function isAllowedByRules(url: URL, rules: AllowRule[]): boolean {
  const scheme = url.protocol === 'https:' ? 'https' : 'http';
  const host = normalizeHostname(url.hostname);
  const port = effectivePort(url, scheme);
  return rules.some((rule) => {
    if (rule.scheme !== undefined && rule.scheme !== scheme) return false;
    if (rule.port !== undefined && rule.port !== port) return false;
    return hostMatchesRule(rule, host);
  });
}

function classifyIpv4(ip: string): IpBlockReason | undefined {
  const parts = ip.split('.');
  if (parts.length !== 4) return 'reserved';
  const a = Number(parts[0]);
  const b = Number(parts[1]);
  const c = Number(parts[2]);
  if (a === 0) return 'unspecified'; // 0.0.0.0/8
  if (a === 10) return 'private'; // 10.0.0.0/8
  if (a === 100 && b !== undefined && b >= 64 && b <= 127) return 'reserved'; // 100.64.0.0/10 CGNAT
  if (a === 127) return 'loopback'; // 127.0.0.0/8
  if (a === 169 && b === 254) return 'link_local'; // 169.254.0.0/16 (incl. 169.254.169.254)
  if (a === 172 && b !== undefined && b >= 16 && b <= 31) return 'private'; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return 'reserved'; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return 'reserved'; // 192.0.2.0/24
  if (a === 192 && b === 168) return 'private'; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return 'reserved'; // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return 'reserved'; // 198.51.100.0/24
  if (a === 203 && b === 0 && c === 113) return 'reserved'; // 203.0.113.0/24
  if (a >= 224 && a <= 239) return 'multicast'; // 224.0.0.0/4
  if (a >= 240) return 'reserved'; // 240.0.0.0/4 incl. 255.255.255.255
  return undefined;
}

function parseIpv6Groups(ip: string): number[] | undefined {
  let text = ip.trim().toLowerCase();
  const zone = text.indexOf('%');
  if (zone >= 0) text = text.slice(0, zone);
  if (text.includes('.')) {
    const lastColon = text.lastIndexOf(':');
    if (lastColon < 0) return undefined;
    const v4 = text.slice(lastColon + 1);
    if (isIP(v4) !== 4) return undefined;
    const [o0 = 0, o1 = 0, o2 = 0, o3 = 0] = v4.split('.').map(Number);
    const hi = ((o0 << 8) | o1).toString(16);
    const lo = ((o2 << 8) | o3).toString(16);
    text = `${text.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return undefined;
  const head = (halves[0] ?? '').split(':').filter((part) => part !== '');
  const tail = halves.length === 2 ? (halves[1] ?? '').split(':').filter((part) => part !== '') : [];
  let groups: string[];
  if (halves.length === 2) {
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return undefined;
    groups = [...head, ...Array.from({ length: missing }, () => '0'), ...tail];
  } else {
    if (head.length !== 8) return undefined;
    groups = head;
  }
  const numbers: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return undefined;
    numbers.push(Number.parseInt(group, 16));
  }
  return numbers;
}

function classifyEmbeddedIpv4(hi: number, lo: number): IpBlockReason | undefined {
  const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  return classifyIpv4(ipv4);
}

function classifyIpv6(ip: string): IpBlockReason | undefined {
  const groups = parseIpv6Groups(ip);
  if (!groups) return 'reserved';
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    if (g6 === 0 && g7 === 0) return 'unspecified'; // ::
    if (g6 === 0 && g7 === 1) return 'loopback'; // ::1
    // IPv4-compatible ::a.b.c.d (deprecated) — classify embedded IPv4
    return classifyEmbeddedIpv4(g6, g7) ?? 'reserved';
  }
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    // IPv4-mapped ::ffff:a.b.c.d
    return classifyEmbeddedIpv4(g6, g7);
  }
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    // NAT64 64:ff9b::/96
    return classifyEmbeddedIpv4(g6, g7) ?? 'reserved';
  }
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0x0001) return 'reserved'; // 64:ff9b:1::/48
  if ((g0 & 0xffc0) === 0xfe80) return 'link_local'; // fe80::/10
  if ((g0 & 0xffc0) === 0xfec0) return 'reserved'; // fec0::/10 site-local (deprecated)
  if ((g0 & 0xfe00) === 0xfc00) return 'private'; // fc00::/7 unique local
  if ((g0 & 0xff00) === 0xff00) return 'multicast'; // ff00::/8
  if (g0 === 0x2001 && g1 === 0x0db8) return 'reserved'; // 2001:db8::/32 documentation
  if (g0 === 0x2001 && g1 === 0x0000) return 'reserved'; // 2001::/32 Teredo
  if (g0 === 0x2002) return 'reserved'; // 2002::/16 6to4
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return 'reserved'; // 100::/64 discard
  return undefined;
}

/** Classify an IP address literal. Returns `undefined` when the address is public. */
export function classifyIp(address: string): IpBlockReason | undefined {
  const bare = normalizeHostname(address);
  const version = isIP(bare);
  if (version === 4) return classifyIpv4(bare);
  if (version === 6) return classifyIpv6(bare);
  return 'reserved';
}

function isLoopbackHostname(host: string): boolean {
  return host === 'localhost' || host.endsWith('.localhost');
}

function blockedAddressMessage(host: string, reason: IpBlockReason, address: string): string {
  return `Egress guard: "${host}" resolves to blocked ${reason} address ${address}`;
}

function isRfc1918Ipv4(address: string): boolean {
  const parts = address.split('.');
  if (parts.length !== 4) return false;
  const a = Number(parts[0]);
  const b = Number(parts[1]);
  if (!Number.isInteger(a) || !Number.isInteger(b)) return false;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

/**
 * Whether a resolved IP literal may be contacted under the explicit opt-ins.
 * Public addresses are allowed; explicit RFC1918 opt-in allows IPv4 private
 * ranges only (IPv6 ULA and IPv4-mapped private forms stay blocked); loopback
 * is never implied by `allowPrivateNetwork`.
 */
export function isAddressAllowed(
  address: string,
  allowLoopback: boolean,
  allowPrivateNetwork: boolean
): boolean {
  const reason = classifyIp(address);
  if (reason === undefined) return true;
  if (reason === 'loopback' && allowLoopback) return true;
  return reason === 'private' && allowPrivateNetwork && isRfc1918Ipv4(address);
}

function validateUrlStatic(
  rawUrl: string,
  rules: AllowRule[],
  allowLoopback: boolean,
  allowPrivateNetwork: boolean
): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch (err) {
    throw new PluginError('network', `Egress guard: invalid URL "${rawUrl}"`, { cause: err });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new PluginError('network', `Egress guard: blocked URL scheme "${url.protocol}"`);
  }
  if (url.username !== '' || url.password !== '') {
    throw new PluginError('network', 'Egress guard: credentials in URL are not allowed');
  }
  const host = normalizeHostname(url.hostname);
  if (host === '') {
    throw new PluginError('network', 'Egress guard: URL has no hostname');
  }
  if (!isAllowedByRules(url, rules)) {
    throw new PluginError('network', `Egress guard: host "${host}" is not in the plugin allowlist`);
  }
  if (isIP(host) !== 0) {
    const reason = classifyIp(host);
    if (reason !== undefined && !isAddressAllowed(host, allowLoopback, allowPrivateNetwork)) {
      throw new PluginError('network', `Egress guard: blocked ${reason} address ${host}`);
    }
  } else if (isLoopbackHostname(host)) {
    if (!allowLoopback) {
      throw new PluginError('network', `Egress guard: blocked loopback host "${host}"`);
    }
  }
  return url;
}

interface ResolvedAddress {
  address: string;
  family: number;
}

type HostResolver = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

function normalizeResolvedFamily(entry: { address: string; family: number }): ResolvedAddress {
  const version = isIP(entry.address);
  return { address: entry.address, family: version !== 0 ? version : entry.family };
}

async function resolveAndValidateHost(
  url: URL,
  allowLoopback: boolean,
  allowPrivateNetwork: boolean,
  resolver?: HostResolver
): Promise<ResolvedAddress> {
  const host = normalizeHostname(url.hostname);
  const literalVersion = isIP(host);
  if (literalVersion !== 0) {
    return { address: host, family: literalVersion }; // already validated statically
  }
  if (isLoopbackHostname(host)) {
    if (!allowLoopback) {
      throw new PluginError('network', `Egress guard: blocked loopback host "${host}"`);
    }
    return { address: '127.0.0.1', family: 4 }; // TEST-ONLY relaxation: pinned to loopback
  }
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = resolver ? await resolver(host) : await lookup(host, { all: true, verbatim: true });
  } catch (err) {
    throw new PluginError('network', `Egress guard: DNS lookup failed for "${host}"`, { cause: err });
  }
  if (addresses.length === 0) {
    throw new PluginError('network', `Egress guard: DNS lookup returned no addresses for "${host}"`);
  }
  for (const entry of addresses) {
    if (isAddressAllowed(entry.address, allowLoopback, allowPrivateNetwork)) continue;
    const reason = classifyIp(entry.address) ?? 'reserved';
    throw new PluginError('network', blockedAddressMessage(host, reason, entry.address));
  }
  const normalized = addresses.map(normalizeResolvedFamily);
  // Pin the first validated address (prefer IPv4) for the actual connection.
  return normalized.find((entry) => entry.family === 4) ?? (normalized[0] as ResolvedAddress);
}

function createPinnedLookup(pin: ResolvedAddress): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all === true) {
      callback(null, [{ address: pin.address, family: pin.family }]);
    } else {
      callback(null, pin.address, pin.family);
    }
  };
}

interface BufferedResponse {
  status: number;
  statusText: string;
  headers: Headers;
  body: Buffer | null;
}

interface PinnedRequestInit {
  method: string;
  headers: Headers;
  body: RequestInit['body'];
  signal: AbortSignal;
}

function serializeRequestBody(body: RequestInit['body'], headers: Headers): Buffer | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (body instanceof URLSearchParams) {
    if (!headers.has('content-type')) headers.set('content-type', 'application/x-www-form-urlencoded;charset=UTF-8');
    return Buffer.from(body.toString(), 'utf8');
  }
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  throw new PluginError('network', 'Egress guard: unsupported request body type');
}

function collectLimited(stream: Readable, maxBytes: number, status: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const fail = (error: unknown): void => {
      if (settled) return;
      settled = true;
      stream.destroy();
      reject(
        error instanceof PluginError
          ? error
          : new PluginError('network', `Failed to read response: ${error instanceof Error ? error.message : String(error)}`, {
              status,
              cause: error
            })
      );
    };
    stream.on('data', (chunk: Buffer | string) => {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      total += buffer.byteLength;
      if (total > maxBytes) {
        fail(new PluginError('network', `Response exceeds maximum size of ${maxBytes} bytes`, { status }));
        return;
      }
      chunks.push(buffer);
    });
    stream.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total));
    });
    stream.on('error', (err) => fail(err));
  });
}

function decodeStream(res: IncomingMessage, encoding: string): Readable {
  if (encoding === 'gzip' || encoding === 'x-gzip') {
    const gunzip = createGunzip();
    res.on('error', (err) => gunzip.destroy(err));
    return res.pipe(gunzip);
  }
  if (encoding === 'deflate') {
    const inflate = createInflate();
    res.on('error', (err) => inflate.destroy(err));
    return res.pipe(inflate);
  }
  if (encoding === 'br') {
    const brotli = createBrotliDecompress();
    res.on('error', (err) => brotli.destroy(err));
    return res.pipe(brotli);
  }
  return res;
}

function requestPinned(
  url: URL,
  req: PinnedRequestInit,
  pin: ResolvedAddress,
  maxBytes: number
): Promise<BufferedResponse> {
  return new Promise((resolve, reject) => {
    const isHttps = url.protocol === 'https:';
    const requestHost = normalizeHostname(url.hostname);
    const headers = new Headers(req.headers);
    headers.set('host', url.host);
    if (!headers.has('accept-encoding')) headers.set('accept-encoding', 'identity');
    const bodyBuffer = serializeRequestBody(req.body, headers);
    if (bodyBuffer !== undefined && !headers.has('content-length')) {
      headers.set('content-length', String(bodyBuffer.byteLength));
    }
    const headerObject: Record<string, string> = {};
    headers.forEach((value, key) => {
      headerObject[key] = value;
    });
    const options: RequestOptions = {
      hostname: requestHost,
      port: url.port !== '' ? Number(url.port) : isHttps ? 443 : 80,
      path: `${url.pathname}${url.search}`,
      method: req.method,
      headers: headerObject,
      lookup: createPinnedLookup(pin),
      signal: req.signal,
      ...(isHttps ? { servername: isIP(requestHost) === 0 ? requestHost : undefined } : {})
    };

    let settled = false;
    const finish = (error: unknown, result?: BufferedResponse): void => {
      if (settled) return;
      settled = true;
      if (error !== undefined) reject(error);
      else resolve(result as BufferedResponse);
    };

    const onResponse = (res: IncomingMessage): void => {
      const status = res.statusCode ?? 0;
      const statusText = res.statusMessage ?? '';
      const responseHeaders = new Headers();
      for (const [key, value] of Object.entries(res.headers)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) {
          for (const entry of value) responseHeaders.append(key, entry);
        } else {
          responseHeaders.set(key, value);
        }
      }
      const declared = responseHeaders.get('content-length');
      if (declared !== null) {
        const declaredBytes = Number(declared);
        if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
          res.destroy();
          finish(new PluginError('network', `Response exceeds maximum size of ${maxBytes} bytes`, { status }));
          return;
        }
      }
      if (status === 204 || status === 205 || status === 304) {
        res.resume();
        res.on('end', () => finish(undefined, { status, statusText, headers: responseHeaders, body: null }));
        res.on('error', (err) => finish(err));
        return;
      }
      const encoding = (responseHeaders.get('content-encoding') ?? '').trim().toLowerCase();
      if (encoding !== '' && encoding !== 'identity' && encoding !== 'gzip' && encoding !== 'x-gzip' && encoding !== 'deflate' && encoding !== 'br') {
        res.destroy();
        finish(new PluginError('network', `Egress guard: unsupported response content-encoding "${encoding}"`, { status }));
        return;
      }
      const stream = decodeStream(res, encoding);
      collectLimited(stream, maxBytes, status).then(
        (body) => finish(undefined, { status, statusText, headers: responseHeaders, body }),
        (err) => {
          res.destroy();
          finish(err);
        }
      );
    };

    const transport = isHttps ? httpsRequest : httpRequest;
    const request = transport(options, onResponse);
    request.on('error', (err) => finish(err));
    if (bodyBuffer !== undefined && req.method !== 'GET' && req.method !== 'HEAD') request.write(bodyBuffer);
    request.end();
  });
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

const CROSS_ORIGIN_SAFE_HEADERS = ['accept', 'accept-language', 'user-agent', 'content-type'] as const;

function stripCrossOriginHeaders(headers: Headers): Headers {
  const next = new Headers();
  for (const name of CROSS_ORIGIN_SAFE_HEADERS) {
    const value = headers.get(name);
    if (value !== null) next.set(name, value);
  }
  return next;
}

function sanitizeResponseHeaders(headers: Headers): Headers {
  const copy = new Headers(headers);
  // The body is re-materialized after decompression/limit checks, so stale framing headers are dropped.
  copy.delete('content-encoding');
  copy.delete('content-length');
  copy.delete('transfer-encoding');
  return copy;
}

interface GuardRuntime {
  rules: AllowRule[];
  allowLoopback: boolean;
  allowPrivateNetwork: boolean;
  readOnlyOnly: boolean;
  rejectRedirects: boolean;
  timeoutMs: number;
  maxResponseBytes: number;
  resolveHost?: HostResolver;
}

const AUTH_HEADER_NAMES = ['authorization', 'proxy-authorization', 'cookie', 'token'] as const;

function hasCrossOriginAuthHeaders(headers: Headers): boolean {
  return AUTH_HEADER_NAMES.some((name) => {
    const value = headers.get(name);
    return value !== null && value.trim() !== '';
  });
}

function resolveRequestUrl(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

async function guardedFetch(input: string | URL | Request, init: RequestInit | undefined, runtime: GuardRuntime): Promise<Response> {
  const rawUrl = resolveRequestUrl(input);
  const baseInit: RequestInit = init ? { ...init } : {};
  const callerSignal = baseInit.signal ?? (typeof input === 'object' && 'signal' in input ? input.signal : undefined);
  const timeoutSignal = AbortSignal.timeout(runtime.timeoutMs);
  const signals: AbortSignal[] = callerSignal ? [timeoutSignal, callerSignal] : [timeoutSignal];
  const signal = AbortSignal.any(signals);

  let method = (baseInit.method ?? 'GET').toUpperCase();
  if (runtime.readOnlyOnly && method !== 'GET') {
    throw new PluginError('read_only_violation', `Egress guard: read-only plugin blocked ${method} request`);
  }
  let body: RequestInit['body'] = baseInit.body;
  let headers = new Headers(baseInit.headers ?? undefined);

  let currentUrl = validateUrlStatic(rawUrl, runtime.rules, runtime.allowLoopback, runtime.allowPrivateNetwork);
  let pin = await resolveAndValidateHost(
    currentUrl,
    runtime.allowLoopback,
    runtime.allowPrivateNetwork,
    runtime.resolveHost
  );

  let redirects = 0;
  for (;;) {
    const hop: PinnedRequestInit = { method, headers, body, signal };
    let raw: BufferedResponse;
    try {
      raw = await requestPinned(currentUrl, hop, pin, runtime.maxResponseBytes);
    } catch (err) {
      if (err instanceof PluginError) throw err;
      if (timeoutSignal.aborted) {
        throw new PluginError('network', `Request timed out after ${runtime.timeoutMs} ms`, { cause: err });
      }
      if (callerSignal?.aborted) {
        throw new PluginError('network', 'Request aborted', { cause: err });
      }
      throw toInboxError(err);
    }
    if (raw.status < 200 || raw.status > 599) {
      throw new PluginError('network', `Egress guard: unexpected HTTP status ${raw.status}`, { status: raw.status });
    }
    const headersSanitized = sanitizeResponseHeaders(raw.headers);
    const response = new Response(raw.body, { status: raw.status, statusText: raw.statusText, headers: headersSanitized });

    if (isRedirectStatus(response.status)) {
      if (runtime.rejectRedirects) {
        throw new PluginError('network', 'Egress guard: redirects are not allowed for this request', {
          status: response.status
        });
      }
      const location = response.headers.get('location');
      if (location !== null && location !== '') {
        if (redirects >= MAX_REDIRECTS) {
          throw new PluginError('network', `Egress guard: too many redirects (max ${MAX_REDIRECTS})`, {
            status: response.status
          });
        }
        redirects += 1;
        let nextUrl: URL;
        try {
          nextUrl = new URL(location, currentUrl);
        } catch (err) {
          throw new PluginError('network', 'Egress guard: invalid redirect location', {
            status: response.status,
            cause: err
          });
        }
        // Every redirect hop is re-validated against the allowlist and IP rules, then re-pinned.
        const validated = validateUrlStatic(
          nextUrl.href,
          runtime.rules,
          runtime.allowLoopback,
          runtime.allowPrivateNetwork
        );
        pin = await resolveAndValidateHost(
          validated,
          runtime.allowLoopback,
          runtime.allowPrivateNetwork,
          runtime.resolveHost
        );
        if (validated.origin !== currentUrl.origin) {
          if (hasCrossOriginAuthHeaders(headers)) {
            throw new PluginError(
              'network',
              'Egress guard: blocked cross-origin redirect with authorization headers',
              { status: response.status }
            );
          }
          headers = stripCrossOriginHeaders(headers);
        }
        if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
          method = 'GET';
          body = undefined;
          headers.delete('content-type');
          headers.delete('content-length');
        }
        if (runtime.readOnlyOnly && method !== 'GET') {
          throw new PluginError(
            'read_only_violation',
            `Egress guard: read-only plugin blocked ${method} redirect request`
          );
        }
        currentUrl = validated;
        continue;
      }
    }

    return response;
  }
}

interface TokenBucket {
  acquire(signal?: AbortSignal): Promise<void>;
}

function createTokenBucket(maxPerSecond: number): TokenBucket {
  const burst = Math.max(1, Math.ceil(maxPerSecond));
  const intervalMs = 1000 / maxPerSecond;
  let tokens = burst;
  let lastRefill = Date.now();
  let queue: Promise<void> = Promise.resolve();

  const wait = (ms: number, signal?: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new PluginError('network', 'Request aborted while waiting for rate limit'));
        return;
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      timer.unref?.();
      const onAbort = (): void => {
        clearTimeout(timer);
        reject(new PluginError('network', 'Request aborted while waiting for rate limit'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });

  return {
    acquire(signal?: AbortSignal): Promise<void> {
      const run = async (): Promise<void> => {
        for (;;) {
          if (signal?.aborted) throw new PluginError('network', 'Request aborted while waiting for rate limit');
          const now = Date.now();
          tokens = Math.min(burst, tokens + (now - lastRefill) / intervalMs);
          lastRefill = now;
          if (tokens >= 1) {
            tokens -= 1;
            return;
          }
          await wait(Math.max(1, Math.ceil((1 - tokens) * intervalMs)), signal);
        }
      };
      const next = queue.then(run, run);
      queue = next.then(
        () => undefined,
        () => undefined
      );
      return next;
    }
  };
}

/**
 * Create the egress-guarded fetch used by plugins. Enforces:
 * - http/https only, no URL credentials, origin/host allowlist (default deny)
 * - manual redirect following (max 3), re-validating each hop
 * - IP validation after DNS resolution (loopback, link-local, private, unspecified,
 *   multicast, reserved ranges blocked)
 * - per-request timeout (default 15 s) and response body limit (default 5 MiB)
 *
 * `allowLoopbackForTests` is TEST-ONLY and relaxes loopback/localhost only.
 */
export function createEgressGuard(options: EgressGuardOptions): EgressGuard {
  const manifest = validateDataSourceManifest(options.manifest);
  const rules = resolveEgressPatterns(manifest, options.config)
    .map(parseAllowRule)
    .filter((rule): rule is AllowRule => rule !== undefined);
  const allowLoopback = options.allowLoopbackForTests === true || options.allowLoopback === true;
  const allowPrivateNetwork = options.allowPrivateNetwork === true;
  const readOnlyOnly = options.readOnlyOnly === true;
  const rejectRedirects = options.rejectRedirects === true;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRequestsPerSecond = options.maxRequestsPerSecond ?? DEFAULT_MAX_REQUESTS_PER_SECOND;
  if (!Number.isFinite(maxRequestsPerSecond) || maxRequestsPerSecond <= 0) {
    throw new PluginError('unknown', 'Egress guard: maxRequestsPerSecond must be a positive number');
  }
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new PluginError('unknown', 'Egress guard: timeoutMs must be a positive number');
  }
  if (!Number.isFinite(maxResponseBytes) || maxResponseBytes < 1) {
    throw new PluginError('unknown', 'Egress guard: maxResponseBytes must be a positive number');
  }
  const rateLimiter = createTokenBucket(maxRequestsPerSecond);
  const runtime: GuardRuntime = {
    rules,
    allowLoopback,
    allowPrivateNetwork,
    readOnlyOnly,
    rejectRedirects,
    timeoutMs,
    maxResponseBytes,
    ...(options.resolveHostForTests ? { resolveHost: options.resolveHostForTests } : {})
  };

  const guardFetch: typeof fetch = async (input, init) => {
    try {
      await rateLimiter.acquire(init?.signal ?? undefined);
      return await guardedFetch(input, init, runtime);
    } catch (err) {
      throw toInboxError(err);
    }
  };

  return {
    fetch: guardFetch,
    assertUrl: (url: string): URL =>
      validateUrlStatic(url, rules, allowLoopback, allowPrivateNetwork)
  };
}

// ---------------------------------------------------------------------------
// Logger + sync orchestration
// ---------------------------------------------------------------------------

export function createPluginLogger(prefix: string, sink: Pick<Console, 'info' | 'warn' | 'error'> = console): PluginLogger {
  return {
    info: (msg: string) => sink.info(`[${prefix}] ${msg}`),
    warn: (msg: string) => sink.warn(`[${prefix}] WARN ${msg}`),
    error: (msg: string) => sink.error(`[${prefix}] ERROR ${msg}`)
  };
}

export interface PluginHostOptions {
  /** TEST-ONLY: allow loopback for local mock servers. Never enable in production. */
  allowLoopbackForTests?: boolean;
  /** Explicit opt-in for trusted local endpoints (mock / self-hosted). */
  allowLoopback?: boolean;
  /** Explicit opt-in for trusted RFC1918 private endpoints. */
  allowPrivateNetwork?: boolean;
  /** Forces HTTP GET only for read-only manifests (set by the plugin worker). */
  readOnlyOnly?: boolean;
  /** Rejects redirects instead of following them. */
  rejectRedirects?: boolean;
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxRequestsPerSecond?: number;
}

export interface RunPluginSyncOptions {
  config: Record<string, unknown>;
  mode: 'full' | 'incremental';
  since?: string;
  cursor?: string;
  pageSize?: number;
  etag?: string;
  hostOptions?: PluginHostOptions;
  /** Optional logger override (e.g. utilityProcess worker logger). Defaults to console. */
  logger?: PluginLogger;
  /** Optional clock override for tests. */
  now?: () => Date;
}

export interface RunPluginSyncResult {
  items: InboxItem[];
  /** Number of unique items kept (after dedupe). */
  dedupedCount: number;
  /** Number of items dropped because their dedupe key was already seen. */
  duplicates: number;
  hasMore: boolean;
  nextCursor?: string;
  pages: number;
  /** Latest rate-limit hint reported by the plugin, when present. */
  rateLimit?: RateLimitInfo;
  etag?: string;
}

async function callPluginWithTimeout<T>(
  label: string,
  timeoutMs: number,
  invoke: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort(new DOMException(`Plugin call timed out after ${timeoutMs}ms`, 'TimeoutError'));
      reject(new PluginError('network', `Plugin "${label}" call timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([
      Promise.resolve().then(() => invoke(controller.signal)),
      timeout
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Run a full sync for a plugin: builds a guarded `PluginContext`, loops
 * `plugin.pull` (bounded to 50 pages, 15s default per call with AbortSignal),
 * dedupes by `(sourceId, externalId, fingerprint)` keeping the first occurrence.
 *
 * Cross-run dedupe / fingerprint update semantics are the caller's (DB)
 * responsibility and are intentionally not implemented here.
 */
export async function runPluginSync(plugin: DataSourcePlugin, options: RunPluginSyncOptions): Promise<RunPluginSyncResult> {
  const validatedPlugin = assertDataSourcePlugin(plugin);
  const manifest = validateDataSourceManifest(validatedPlugin.manifest);
  const guard = createEgressGuard({
    manifest,
    config: options.config,
    allowLoopbackForTests: options.hostOptions?.allowLoopbackForTests,
    allowLoopback: options.hostOptions?.allowLoopback,
    allowPrivateNetwork: options.hostOptions?.allowPrivateNetwork,
    readOnlyOnly: options.hostOptions?.readOnlyOnly,
    rejectRedirects: options.hostOptions?.rejectRedirects,
    timeoutMs: options.hostOptions?.timeoutMs,
    maxResponseBytes: options.hostOptions?.maxResponseBytes,
    maxRequestsPerSecond: options.hostOptions?.maxRequestsPerSecond
  });
  const timeoutMs = options.hostOptions?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const baseContext = {
    config: { ...options.config },
    fetch: guard.fetch,
    now: options.now ?? (() => new Date()),
    logger: options.logger ?? createPluginLogger(manifest.id)
  };

  const seen = new Map<string, InboxItem>();
  let duplicates = 0;
  let pages = 0;
  let cursor = options.cursor;
  let hasMore = false;
  let nextCursor: string | undefined;
  let rateLimit: RateLimitInfo | undefined;
  let etag: string | undefined;

  while (pages < MAX_PAGES_PER_SYNC) {
    const pullOptions: PullOptions = { mode: options.mode };
    if (options.since !== undefined) pullOptions.since = options.since;
    if (cursor !== undefined) pullOptions.cursor = cursor;
    if (options.pageSize !== undefined) pullOptions.pageSize = options.pageSize;
    if (options.etag !== undefined && pages === 0) pullOptions.etag = options.etag;

    let result: PullResult;
    try {
      result = await callPluginWithTimeout(manifest.id, timeoutMs, (signal) =>
        validatedPlugin.pull({ ...baseContext, signal }, pullOptions)
      );
    } catch (err) {
      throw toInboxError(err);
    }
    pages += 1;

    if (
      typeof result !== 'object' ||
      result === null ||
      !Array.isArray(result.items) ||
      typeof result.hasMore !== 'boolean'
    ) {
      throw new PluginError('schema_mismatch', `Plugin "${manifest.id}" returned an invalid PullResult`);
    }
    if (result.rateLimit !== undefined) {
      const parsedRateLimit = RateLimitInfoSchema.safeParse(result.rateLimit);
      if (!parsedRateLimit.success) {
        throw new PluginError(
          'schema_mismatch',
          `Plugin "${manifest.id}" returned an invalid rateLimit: ${formatZodError(parsedRateLimit.error)}`
        );
      }
      rateLimit = parsedRateLimit.data;
    }
    if (result.etag !== undefined) {
      if (typeof result.etag !== 'string') {
        throw new PluginError('schema_mismatch', `Plugin "${manifest.id}" returned an invalid etag`);
      }
      etag = result.etag;
    }

    for (const rawItem of result.items) {
      const parsed = InboxItemSchema.safeParse(rawItem);
      if (!parsed.success) {
        throw new PluginError(
          'schema_mismatch',
          `Plugin "${manifest.id}" returned an invalid InboxItem: ${formatZodError(parsed.error)}`
        );
      }
      const item: InboxItem = parsed.data;
      const key = dedupeKey(item);
      if (seen.has(key)) {
        duplicates += 1;
      } else {
        seen.set(key, item);
      }
    }

    hasMore = result.hasMore;
    nextCursor = result.hasMore ? result.nextCursor : undefined;

    if (!result.hasMore) break;
    if (nextCursor === undefined || nextCursor === '') {
      baseContext.logger.warn('plugin reported hasMore=true without nextCursor; stopping pagination');
      break;
    }
    if (nextCursor === cursor) {
      throw new PluginError('schema_mismatch', `Plugin "${manifest.id}" returned hasMore=true with an unchanged cursor`);
    }
    cursor = nextCursor;
  }

  const items = [...seen.values()];
  const output: RunPluginSyncResult = {
    items,
    dedupedCount: items.length,
    duplicates,
    hasMore,
    nextCursor,
    pages
  };
  if (rateLimit !== undefined) output.rateLimit = rateLimit;
  if (etag !== undefined) output.etag = etag;
  return output;
}

export interface RunPluginTestConnectionOptions {
  config: Record<string, unknown>;
  hostOptions?: PluginHostOptions;
  logger?: PluginLogger;
  now?: () => Date;
}

/**
 * Run a plugin's connectivity probe with the same egress guard and timeout as
 * sync. Errors thrown by the plugin are normalized to `{ ok: false, message }`.
 */
export async function runPluginTestConnection(
  plugin: DataSourcePlugin,
  options: RunPluginTestConnectionOptions
): Promise<TestConnectionResult> {
  const validatedPlugin = assertDataSourcePlugin(plugin);
  const manifest = validateDataSourceManifest(validatedPlugin.manifest);
  const guard = createEgressGuard({
    manifest,
    config: options.config,
    allowLoopbackForTests: options.hostOptions?.allowLoopbackForTests,
    allowLoopback: options.hostOptions?.allowLoopback,
    allowPrivateNetwork: options.hostOptions?.allowPrivateNetwork,
    readOnlyOnly: options.hostOptions?.readOnlyOnly,
    rejectRedirects: options.hostOptions?.rejectRedirects,
    timeoutMs: options.hostOptions?.timeoutMs,
    maxResponseBytes: options.hostOptions?.maxResponseBytes,
    maxRequestsPerSecond: options.hostOptions?.maxRequestsPerSecond
  });
  const timeoutMs = options.hostOptions?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const context = {
    config: { ...options.config },
    fetch: guard.fetch,
    now: options.now ?? (() => new Date()),
    logger: options.logger ?? createPluginLogger(manifest.id)
  };
  try {
    const result = await callPluginWithTimeout(manifest.id, timeoutMs, (signal) =>
      validatedPlugin.testConnection({ ...context, signal })
    );
    if (
      typeof result !== 'object' ||
      result === null ||
      typeof result.ok !== 'boolean' ||
      (result.message !== undefined && typeof result.message !== 'string')
    ) {
      return { ok: false, message: 'schema_mismatch' };
    }
    return result.message !== undefined ? { ok: result.ok, message: result.message } : { ok: result.ok };
  } catch (err) {
    return { ok: false, message: toInboxError(err).code };
  }
}

// ---------------------------------------------------------------------------
// Backoff + auto-pause
// ---------------------------------------------------------------------------

export const MAX_BACKOFF_MS = 60 * 60 * 1000;
export const AUTO_PAUSE_FAILURE_THRESHOLD = 5;

/**
 * Exponential backoff: 1, 2, 4, 8, 16, 32, 60, 60, ... minutes (capped at 60 min).
 * `consecutiveFailures` is 1-based; values < 1 are treated as 1.
 */
export function nextBackoffMs(consecutiveFailures: number): number {
  const failures = Number.isFinite(consecutiveFailures) ? Math.floor(consecutiveFailures) : 1;
  const exponent = Math.min(Math.max(failures - 1, 0), 6);
  const minutes = Math.min(60, 2 ** exponent);
  return minutes * 60 * 1000;
}

export interface SyncFailureState {
  consecutiveFailures: number;
  autoPaused: boolean;
}

/**
 * Tracks consecutive sync failures; auto-pauses a source after 5 consecutive
 * failures (threshold configurable). A success resets both counters.
 */
export class SyncFailureTracker {
  private failures = 0;
  private paused = false;
  private readonly threshold: number;

  constructor(autoPauseThreshold: number = AUTO_PAUSE_FAILURE_THRESHOLD) {
    this.threshold = Number.isFinite(autoPauseThreshold) ? Math.max(1, Math.floor(autoPauseThreshold)) : AUTO_PAUSE_FAILURE_THRESHOLD;
  }

  get consecutiveFailures(): number {
    return this.failures;
  }

  get autoPaused(): boolean {
    return this.paused;
  }

  get autoPauseThreshold(): number {
    return this.threshold;
  }

  /** Backoff to wait before the next attempt; 0 when there are no recorded failures. */
  backoffMs(): number {
    return this.failures > 0 ? nextBackoffMs(this.failures) : 0;
  }

  snapshot(): SyncFailureState {
    return { consecutiveFailures: this.failures, autoPaused: this.paused };
  }

  recordFailure(): SyncFailureState {
    this.failures += 1;
    if (this.failures >= this.threshold) this.paused = true;
    return this.snapshot();
  }

  recordSuccess(): SyncFailureState {
    this.failures = 0;
    this.paused = false;
    return this.snapshot();
  }

  /** Manual reset (e.g. user clicks "retry" and re-enables a paused source). */
  reset(): SyncFailureState {
    return this.recordSuccess();
  }
}
