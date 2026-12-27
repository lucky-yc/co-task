import { describe, expect, it } from 'vitest';
import type { AgentModelsState } from '../src/renderer/store';
import {
  buildSeedPresets,
  countPresetAgents,
  createPresetAgent,
  filterPresetAgents,
  glyphFromName,
  normalizePresetAgents,
  resolveDefaultModelLabel,
  resolvePresetModelLabel,
  setPresetAgentArchived,
  toneFromName,
  updatePresetAgent
} from '../src/renderer/lib/presetAgents';

function readyModels(state: Partial<AgentModelsState> = {}): AgentModelsState {
  return {
    status: 'ready',
    models: [
      { modelId: 'qmodel_latest', name: 'Qwen4-Max', description: 'Reasoning' },
      { modelId: 'dfmodel', name: 'DeepSeek-Flash', description: 'Fast reasoning' },
      { modelId: 'mmodel_latest', name: 'MiniMax-M4', description: 'General' }
    ],
    currentModelId: 'dfmodel',
    ...state
  };
}

describe('renderer: preset agents helpers', () => {
  it('builds deterministic seeds for live and prototype backends', () => {
    const live = buildSeedPresets(true);
    expect(live.map((preset) => preset.id)).toEqual([
      'preset-weekly',
      'preset-requirements',
      'preset-review',
      'preset-meeting'
    ]);
    expect(live.every((preset) => preset.externalAgentId === 'agent_mock')).toBe(true);
    expect(countPresetAgents(live)).toEqual({ active: 3, archived: 1 });
    expect(live[3]?.archived).toBe(true);

    const prototype = buildSeedPresets(false);
    expect(new Set(prototype.map((preset) => preset.externalAgentId))).toEqual(
      new Set(['agent_weekly', 'agent_code', 'agent_research'])
    );
  });

  it('derives glyph and tone from the preset name', () => {
    expect(glyphFromName('周报整理')).toBe('周');
    expect(glyphFromName('  review notes')).toBe('R');
    expect(glyphFromName('   ')).toBe('智');
    expect(toneFromName('周报整理')).toBe(toneFromName('周报整理'));
    expect(['jade', 'ochre', 'slate', 'plum', 'teal', 'rose']).toContain(toneFromName('发布检查'));
  });

  it('normalizes stored records and drops invalid duplicates', () => {
    const seeds = buildSeedPresets(true);
    const raw = [
      seeds[0],
      seeds[0],
      { ...seeds[1], permissionMode: 'bogus', tone: 'neon', glyph: '' },
      { id: '', name: '缺少 id', externalAgentId: 'agent_mock' },
      { id: 'missing-agent', name: '缺少外部智能体' },
      null,
      'not-an-object'
    ];
    const normalized = normalizePresetAgents(raw);
    expect(normalized.map((preset) => preset.id)).toEqual(['preset-weekly', 'preset-requirements']);
    expect(normalized[1]?.permissionMode).toBe('ask');
    expect(normalized[1]?.tone).toBe(toneFromName('需求拆解'));
    expect(normalized[1]?.glyph).toBe('需');
    expect(normalizePresetAgents({ not: 'an array' })).toEqual([]);
  });

  it('filters by tab and tokens across name and description', () => {
    const seeds = buildSeedPresets(true);
    expect(filterPresetAgents(seeds, 'active', '').map((preset) => preset.id)).toEqual([
      'preset-weekly',
      'preset-requirements',
      'preset-review'
    ]);
    expect(filterPresetAgents(seeds, 'archived', '').map((preset) => preset.id)).toEqual([
      'preset-meeting'
    ]);
    expect(filterPresetAgents(seeds, 'active', '周报').map((preset) => preset.id)).toEqual([
      'preset-weekly'
    ]);
    expect(filterPresetAgents(seeds, 'active', '可验收').map((preset) => preset.id)).toEqual([
      'preset-requirements'
    ]);
    expect(filterPresetAgents(seeds, 'active', '回归 测试').map((preset) => preset.id)).toEqual([
      'preset-review'
    ]);
    expect(filterPresetAgents(seeds, 'archived', '会议')).toHaveLength(1);
    expect(filterPresetAgents(seeds, 'active', '会议')).toEqual([]);
    expect(filterPresetAgents(seeds, 'active', '不存在的关键词')).toEqual([]);
  });

  it('resolves default and preset model labels from loaded model options', () => {
    expect(resolveDefaultModelLabel(undefined)).toBe('跟随外部智能体默认');
    expect(resolveDefaultModelLabel({ status: 'loading', models: [] })).toBe('跟随外部智能体默认');
    expect(resolveDefaultModelLabel(readyModels())).toBe('跟随默认 · DeepSeek-Flash');
    expect(resolveDefaultModelLabel(readyModels({ currentModelId: undefined }))).toBe(
      '跟随外部智能体默认'
    );
    expect(resolveDefaultModelLabel({ status: 'error', models: [], error: 'boom' })).toBe(
      '跟随外部智能体默认'
    );

    const preset = { modelId: 'qmodel_latest', modelLabel: '旧名称' };
    expect(resolvePresetModelLabel(preset, readyModels())).toBe('Qwen4-Max');
    expect(resolvePresetModelLabel({ modelId: null, modelLabel: null }, readyModels())).toBe(
      '跟随默认 · DeepSeek-Flash'
    );
    expect(resolvePresetModelLabel({ modelId: 'dfmodel', modelLabel: 'DeepSeek-Flash' }, undefined)).toBe(
      'DeepSeek-Flash'
    );
    expect(resolvePresetModelLabel({ modelId: 'unknown', modelLabel: null }, readyModels())).toBe(
      'unknown'
    );
    expect(resolvePresetModelLabel({ modelId: null, modelLabel: null }, undefined)).toBe(
      '跟随外部智能体默认'
    );
  });

  it('creates, updates, archives and restores presets in the shared cache', () => {
    const created = createPresetAgent({
      name: '  发布检查  ',
      description: ' 发版前检查。 ',
      instructions: ' 1. 核对清单 ',
      externalAgentId: 'agent_mock',
      externalAgentName: '本地 Mock ACP 智能体',
      modelId: ' dfmodel ',
      modelLabel: ' DeepSeek-Flash ',
      permissionMode: 'auto_edit'
    });
    expect(created.id).toMatch(/^preset-/);
    expect(created).toMatchObject({
      name: '发布检查',
      description: '发版前检查。',
      instructions: '1. 核对清单',
      modelId: 'dfmodel',
      modelLabel: 'DeepSeek-Flash',
      permissionMode: 'auto_edit',
      glyph: '发',
      archived: false
    });

    const updated = updatePresetAgent(created.id, {
      name: '发布复核',
      description: '复核清单。',
      instructions: '2. 复核',
      externalAgentId: 'agent_mock',
      externalAgentName: '本地 Mock ACP 智能体',
      modelId: null,
      modelLabel: null,
      permissionMode: 'read_only'
    });
    expect(updated).toMatchObject({
      id: created.id,
      name: '发布复核',
      glyph: '发',
      modelId: null,
      modelLabel: null,
      permissionMode: 'read_only',
      archived: false
    });
    expect(updated?.tone).toBe(created.tone);

    const archived = setPresetAgentArchived(created.id, true);
    expect(archived?.archived).toBe(true);

    const editedWhileArchived = updatePresetAgent(created.id, {
      name: '发布复核',
      description: '复核清单与回归结果。',
      instructions: '2. 复核并记录',
      externalAgentId: 'agent_mock',
      externalAgentName: '本地 Mock ACP 智能体',
      modelId: 'dfmodel',
      modelLabel: 'DeepSeek-Flash',
      permissionMode: 'ask'
    });
    expect(editedWhileArchived).toMatchObject({
      archived: true,
      description: '复核清单与回归结果。',
      modelId: 'dfmodel',
      permissionMode: 'ask'
    });

    const restored = setPresetAgentArchived(created.id, false);
    expect(restored?.archived).toBe(false);

    expect(
      updatePresetAgent('preset-missing', {
        name: '不存在',
        description: '',
        instructions: '',
        externalAgentId: 'agent_mock',
        externalAgentName: '本地 Mock ACP 智能体',
        modelId: null,
        modelLabel: null,
        permissionMode: 'ask'
      })
    ).toBeNull();
    expect(setPresetAgentArchived('preset-missing', true)).toBeNull();
  });
});
