import { EXTERNAL_AGENT_MODEL_VALUE_MAX_LENGTH, type ExternalAgentModelOption } from '@cotask/core';
import type { AcpNewSessionResult } from '@cotask/acp-host';

const MAX_MODEL_OPTIONS = 200;
const MAX_NAME_LENGTH = 200;
const MAX_DESCRIPTION_LENGTH = 500;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function normalizeValue(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > EXTERNAL_AGENT_MODEL_VALUE_MAX_LENGTH ||
    hasControlCharacters(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

function normalizeName(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const collapsed = raw.trim().replace(/\s+/g, ' ');
  return collapsed.length > 0 ? collapsed.slice(0, MAX_NAME_LENGTH) : fallback;
}

function normalizeDescription(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const collapsed = raw.trim().replace(/\s+/g, ' ');
  return collapsed.length > 0 ? collapsed.slice(0, MAX_DESCRIPTION_LENGTH) : null;
}

function collectChoices(
  raw: unknown,
  out: ExternalAgentModelOption[],
  seen: Set<string>
): void {
  if (!Array.isArray(raw)) return;
  for (const item of raw) {
    if (out.length >= MAX_MODEL_OPTIONS) return;
    if (!isRecord(item)) continue;
    if (Array.isArray(item['options'])) {
      collectChoices(item['options'], out, seen);
      continue;
    }
    const value = normalizeValue(item['value']);
    if (value === null || seen.has(value)) continue;
    seen.add(value);
    out.push({
      value,
      name: normalizeName(item['name'], value),
      description: normalizeDescription(item['description'])
    });
  }
}

function findModelSelectOption(
  options: Array<Record<string, unknown>> | null
): Record<string, unknown> | null {
  if (!options) return null;
  for (const option of options) {
    if (option['type'] !== 'select') continue;
    if (option['category'] === 'model') return option;
    if (option['category'] == null && option['id'] === 'model') return option;
  }
  return null;
}

export function extractModelOptions(
  result: Pick<AcpNewSessionResult, 'configOptions' | 'models'>
): ExternalAgentModelOption[] {
  const options: ExternalAgentModelOption[] = [];
  const seen = new Set<string>();
  const select = findModelSelectOption(result.configOptions);
  if (select) collectChoices(select['options'], options, seen);
  if (options.length > 0) return options;

  for (const model of result.models?.availableModels ?? []) {
    if (options.length >= MAX_MODEL_OPTIONS) break;
    const value = normalizeValue(model.modelId);
    if (value === null || seen.has(value)) continue;
    seen.add(value);
    options.push({
      value,
      name: normalizeName(model.name, value),
      description: normalizeDescription(model.description)
    });
  }
  return options;
}
