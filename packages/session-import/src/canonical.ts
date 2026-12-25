export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Deterministic compact JSON: object keys are sorted recursively, `undefined`
 * object properties are dropped, array holes become `null`, non-finite numbers
 * become `null`, and `toJSON` is honored. Two structurally equal values always
 * produce the same string, which keeps `raw_json` and `replayHash` stable.
 */
export function canonicalJsonStringify(value: unknown): string {
  const canonical = canonicalize(value, new WeakSet<object>(), false);
  const json = JSON.stringify(canonical);
  if (json === undefined) {
    throw new TypeError('Value is not JSON serializable');
  }
  return json;
}

function canonicalize(value: unknown, seen: WeakSet<object>, inArray: boolean): unknown {
  if (value === null) {
    return null;
  }
  const type = typeof value;
  if (type === 'string' || type === 'boolean') {
    return value;
  }
  if (type === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (type === 'bigint') {
    throw new TypeError('BigInt values are not JSON serializable');
  }
  if (type === 'undefined' || type === 'function' || type === 'symbol') {
    return inArray ? null : undefined;
  }
  const objectValue = value as object;
  if (seen.has(objectValue)) {
    throw new TypeError('Converting circular structure to JSON');
  }
  seen.add(objectValue);
  try {
    if (Array.isArray(objectValue)) {
      return objectValue.map((item) => canonicalize(item, seen, true));
    }
    const toJson = (objectValue as { toJSON?: unknown }).toJSON;
    if (typeof toJson === 'function') {
      return canonicalize(toJson.call(objectValue), seen, inArray);
    }
    const record = objectValue as Record<string, unknown>;
    // Null prototype so untrusted keys like "__proto__" stay plain data properties.
    const sorted = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(record).sort()) {
      const child = canonicalize(record[key], seen, false);
      if (child !== undefined) {
        sorted[key] = child;
      }
    }
    return sorted;
  } finally {
    seen.delete(objectValue);
  }
}
