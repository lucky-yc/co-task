import { useSyncExternalStore } from 'react';
import type { AgentModelsState } from '../store';
import type { PermissionMode, Tone } from '../fixtures/types';

export const PRESET_AGENTS_STORAGE_KEY = 'cotask.presetAgents.v1';

const TONES: readonly Tone[] = ['jade', 'ochre', 'slate', 'plum', 'teal', 'rose'];
const PERMISSION_MODES: readonly PermissionMode[] = ['read_only', 'ask', 'auto_edit', 'full_access'];

export type PresetTab = 'active' | 'archived';

export interface PresetAgent {
  id: string;
  name: string;
  /** 调用说明：展示在卡片上，检索也匹配这里。 */
  description: string;
  instructions: string;
  externalAgentId: string;
  externalAgentName: string;
  modelId: string | null;
  modelLabel: string | null;
  permissionMode: PermissionMode;
  glyph: string;
  tone: Tone;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export type PresetAgentInput = Pick<
  PresetAgent,
  | 'name'
  | 'description'
  | 'instructions'
  | 'externalAgentId'
  | 'externalAgentName'
  | 'modelId'
  | 'modelLabel'
  | 'permissionMode'
>;

function isTone(value: unknown): value is Tone {
  return typeof value === 'string' && (TONES as readonly string[]).includes(value);
}

function isPermissionMode(value: unknown): value is PermissionMode {
  return typeof value === 'string' && (PERMISSION_MODES as readonly string[]).includes(value);
}

export function glyphFromName(name: string): string {
  const first = Array.from(name.trim())[0] ?? '智';
  return first.toUpperCase();
}

export function toneFromName(name: string): Tone {
  let hash = 0;
  for (const char of name.trim()) {
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 9973;
  }
  return TONES[hash % TONES.length] ?? 'slate';
}

interface SeedSpec {
  id: string;
  name: string;
  description: string;
  instructions: string;
  externalAgentId: string;
  externalAgentName: string;
  modelId: string | null;
  modelLabel: string | null;
  permissionMode: PermissionMode;
  glyph: string;
  tone: Tone;
  archived: boolean;
}

function buildSeedSpecs(useMockAgent: boolean): SeedSpec[] {
  const mock = { id: 'agent_mock', name: '本地 Mock ACP 智能体' };
  const weekly = useMockAgent ? mock : { id: 'agent_weekly', name: '周报助手' };
  const code = useMockAgent ? mock : { id: 'agent_code', name: '编码搭档' };
  const research = useMockAgent ? mock : { id: 'agent_research', name: '研究助理' };

  return [
    {
      id: 'preset-weekly',
      name: '周报整理',
      description: '汇总本周任务进展、风险与待办，整理成可直接发送的周报草稿。',
      instructions:
        '你负责把本周的工作记录整理成周报。\n\n' +
        '1. 先读取本周完成的任务、进行中的事项和未处理的风险，不要编造未记录的内容。\n' +
        '2. 按「本周完成」「进行中」「风险与需要的支持」「下周计划」四部分输出。\n' +
        '3. 每条结论后标注来源任务或会话，缺失的数据单独列出。\n' +
        '4. 语气简洁、客观，默认控制在 400 字以内。',
      externalAgentId: weekly.id,
      externalAgentName: weekly.name,
      modelId: 'dfmodel',
      modelLabel: 'DeepSeek-Flash',
      permissionMode: 'read_only',
      glyph: '周',
      tone: 'jade',
      archived: false
    },
    {
      id: 'preset-requirements',
      name: '需求拆解',
      description: '把一句话需求拆成目标、边界与可验收的任务清单。',
      instructions:
        '你负责把模糊需求拆成可执行的任务。\n\n' +
        '1. 先用一句话复述需求目标，并列出已知约束与假设。\n' +
        '2. 把工作拆成 3–7 个可独立验收的任务，每个任务写清完成标准。\n' +
        '3. 标出需要用户确认的问题，不确定的地方直接提问，不要自行补全。\n' +
        '4. 输出按优先级排序的任务清单，可直接导入 CoTask。',
      externalAgentId: code.id,
      externalAgentName: code.name,
      modelId: 'qmodel_latest',
      modelLabel: 'Qwen4-Max',
      permissionMode: 'ask',
      glyph: '需',
      tone: 'ochre',
      archived: false
    },
    {
      id: 'preset-review',
      name: '代码审阅',
      description: '对照变更逐项检查风险、遗漏与回归测试建议。',
      instructions:
        '你负责审阅当前变更，重点找正确性与回归风险。\n\n' +
        '1. 先阅读变更涉及的上下文与测试，再逐文件检查。\n' +
        '2. 每个问题写清位置、触发条件、影响范围和建议修法；只报告能复现的问题。\n' +
        '3. 列出本次变更缺少的测试场景，并给出最小验证命令。\n' +
        '4. 不直接修改代码，把结论按严重程度从高到低排列。',
      externalAgentId: code.id,
      externalAgentName: code.name,
      modelId: 'mmodel_latest',
      modelLabel: 'MiniMax-M4',
      permissionMode: 'auto_edit',
      glyph: '审',
      tone: 'slate',
      archived: false
    },
    {
      id: 'preset-meeting',
      name: '会议纪要',
      description: '把会议记录整理成决议、待办与负责人。',
      instructions:
        '你负责把会议记录整理成可跟进的纪要。\n\n' +
        '1. 按「结论」「待办」「待定问题」三部分输出。\n' +
        '2. 每条待办写清负责人和截止时间，没提到就标记为待确认。\n' +
        '3. 只保留与决策和行动相关的信息，不复述寒暄。',
      externalAgentId: research.id,
      externalAgentName: research.name,
      modelId: null,
      modelLabel: null,
      permissionMode: 'read_only',
      glyph: '会',
      tone: 'plum',
      archived: true
    }
  ];
}

function seedTimestamp(index: number): string {
  return new Date(Date.UTC(2026, 0, 5 + index, 9, 0, 0)).toISOString();
}

export function buildSeedPresets(useMockAgent: boolean): PresetAgent[] {
  return buildSeedSpecs(useMockAgent).map((spec, index) => ({
    ...spec,
    createdAt: seedTimestamp(index),
    updatedAt: seedTimestamp(index)
  }));
}

function normalizeInput(input: PresetAgentInput): PresetAgentInput {
  const modelId = input.modelId?.trim() || null;
  return {
    name: input.name.trim(),
    description: input.description.trim(),
    instructions: input.instructions.trim(),
    externalAgentId: input.externalAgentId.trim(),
    externalAgentName: input.externalAgentName.trim(),
    modelId,
    modelLabel: modelId ? input.modelLabel?.trim() || null : null,
    permissionMode: isPermissionMode(input.permissionMode) ? input.permissionMode : 'ask'
  };
}

export function normalizePresetAgents(raw: unknown): PresetAgent[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const presets: PresetAgent[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const record = item as Record<string, unknown>;
    const id = typeof record.id === 'string' ? record.id.trim() : '';
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    const externalAgentId =
      typeof record.externalAgentId === 'string' ? record.externalAgentId.trim() : '';
    if (!id || !name || !externalAgentId || seen.has(id)) {
      continue;
    }
    seen.add(id);
    const modelId = typeof record.modelId === 'string' ? record.modelId.trim() || null : null;
    const modelLabel =
      modelId && typeof record.modelLabel === 'string' && record.modelLabel.trim()
        ? record.modelLabel.trim()
        : null;
    const externalAgentName =
      typeof record.externalAgentName === 'string' && record.externalAgentName.trim()
        ? record.externalAgentName.trim()
        : externalAgentId;
    const createdAt =
      typeof record.createdAt === 'string' && record.createdAt ? record.createdAt : '';
    const updatedAt =
      typeof record.updatedAt === 'string' && record.updatedAt ? record.updatedAt : createdAt;
    presets.push({
      id,
      name,
      description: typeof record.description === 'string' ? record.description.trim() : '',
      instructions: typeof record.instructions === 'string' ? record.instructions.trim() : '',
      externalAgentId,
      externalAgentName,
      modelId,
      modelLabel,
      permissionMode: isPermissionMode(record.permissionMode) ? record.permissionMode : 'ask',
      glyph:
        typeof record.glyph === 'string' && record.glyph.trim()
          ? record.glyph.trim()
          : glyphFromName(name),
      tone: isTone(record.tone) ? record.tone : toneFromName(name),
      archived: record.archived === true,
      createdAt,
      updatedAt
    });
  }
  return presets;
}

function hasDesktopBridge(): boolean {
  return typeof window !== 'undefined' && Boolean((window as { api?: unknown }).api);
}

function loadInitialPresets(): PresetAgent[] {
  const fallback = buildSeedPresets(hasDesktopBridge());
  if (typeof window === 'undefined') {
    return fallback;
  }
  try {
    const raw = window.localStorage.getItem(PRESET_AGENTS_STORAGE_KEY);
    if (!raw) {
      return fallback;
    }
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? normalizePresetAgents(parsed) : fallback;
  } catch {
    return fallback;
  }
}

let cache: PresetAgent[] | null = null;
const listeners = new Set<() => void>();

function getSnapshot(): PresetAgent[] {
  if (cache === null) {
    cache = loadInitialPresets();
  }
  return cache;
}

function persist(next: PresetAgent[]): void {
  cache = next;
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(PRESET_AGENTS_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // localStorage 不可用时仅保留当前会话内状态。
  }
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePresetAgents(): PresetAgent[] {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function newPresetId(): string {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : '';
  const suffix = random || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return `preset-${suffix}`;
}

export function createPresetAgent(input: PresetAgentInput): PresetAgent {
  const normalized = normalizeInput(input);
  const now = new Date().toISOString();
  const preset: PresetAgent = {
    id: newPresetId(),
    ...normalized,
    glyph: glyphFromName(normalized.name),
    tone: toneFromName(normalized.name),
    archived: false,
    createdAt: now,
    updatedAt: now
  };
  persist([preset, ...getSnapshot()]);
  return preset;
}

export function updatePresetAgent(id: string, input: PresetAgentInput): PresetAgent | null {
  const current = getSnapshot();
  const existing = current.find((preset) => preset.id === id);
  if (!existing) {
    return null;
  }
  const normalized = normalizeInput(input);
  const updated: PresetAgent = {
    ...existing,
    ...normalized,
    glyph: glyphFromName(normalized.name),
    updatedAt: new Date().toISOString()
  };
  persist(current.map((preset) => (preset.id === id ? updated : preset)));
  return updated;
}

export function setPresetAgentArchived(id: string, archived: boolean): PresetAgent | null {
  const current = getSnapshot();
  const existing = current.find((preset) => preset.id === id);
  if (!existing) {
    return null;
  }
  const updated: PresetAgent = {
    ...existing,
    archived,
    updatedAt: new Date().toISOString()
  };
  persist(current.map((preset) => (preset.id === id ? updated : preset)));
  return updated;
}

export function filterPresetAgents(
  presets: readonly PresetAgent[],
  tab: PresetTab,
  query: string
): PresetAgent[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return presets.filter((preset) => {
    if (tab === 'archived' ? !preset.archived : preset.archived) {
      return false;
    }
    if (tokens.length === 0) {
      return true;
    }
    const haystack = `${preset.name} ${preset.description}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

export function countPresetAgents(presets: readonly PresetAgent[]): {
  active: number;
  archived: number;
} {
  let active = 0;
  let archived = 0;
  for (const preset of presets) {
    if (preset.archived) {
      archived += 1;
    } else {
      active += 1;
    }
  }
  return { active, archived };
}

export function resolveDefaultModelLabel(modelsState?: AgentModelsState): string {
  const current =
    modelsState?.status === 'ready'
      ? modelsState.models.find((model) => model.modelId === modelsState.currentModelId)
      : undefined;
  return current ? `跟随默认 · ${current.name}` : '跟随外部智能体默认';
}

export function resolvePresetModelLabel(
  preset: Pick<PresetAgent, 'modelId' | 'modelLabel'>,
  modelsState?: AgentModelsState
): string {
  if (!preset.modelId) {
    return resolveDefaultModelLabel(modelsState);
  }
  const match =
    modelsState?.status === 'ready'
      ? modelsState.models.find((model) => model.modelId === preset.modelId)
      : undefined;
  return match?.name ?? preset.modelLabel ?? preset.modelId;
}
