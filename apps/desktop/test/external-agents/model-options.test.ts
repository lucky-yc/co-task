import { describe, expect, it } from 'vitest';
import type { AcpNewSessionResult } from '@cotask/acp-host';
import { extractModelOptions } from '../../src/main/services/external-agents/model-options';

type ProbeResult = Pick<AcpNewSessionResult, 'configOptions' | 'models'>;

function probe(partial: Partial<ProbeResult>): ProbeResult {
  return { configOptions: [], models: null, ...partial };
}

describe('extractModelOptions', () => {
  it('reads the model select config option before availableModels and normalizes fields', () => {
    const result = probe({
      configOptions: [
        { id: 'mode', type: 'select', category: 'mode', options: [{ value: 'code', name: 'Code' }] },
        {
          id: 'model',
          type: 'select',
          category: 'model',
          options: [
            { value: ' auto ', name: '  Auto   (default) ', description: '  Reasoning \n Vision ' },
            { value: 'auto', name: 'Duplicate', description: 'Ignored duplicate' },
            { value: '   ', name: 'Invalid empty' },
            { value: 'bad\u0000value', name: 'Invalid control' },
            { value: 'm'.repeat(129), name: 'Invalid length' },
            { value: 'dfmodel', name: '   ', description: '   ' }
          ]
        }
      ],
      models: {
        availableModels: [{ modelId: 'fallback', name: 'Fallback', description: 'Should not win' }],
        currentModelId: 'auto'
      }
    });
    expect(extractModelOptions(result)).toEqual([
      { value: 'auto', name: 'Auto (default)', description: 'Reasoning Vision' },
      { value: 'dfmodel', name: 'dfmodel', description: null }
    ]);
  });

  it('accepts a model select with null category and flattened grouped choices', () => {
    const result = probe({
      configOptions: [
        {
          id: 'model',
          type: 'select',
          category: null,
          options: [
            { group: 'fast', options: [{ value: 'qfmodel', name: 'Qwen3.8-Flash' }] },
            { value: 'dfmodel', name: 'DeepSeek-Flash', description: 'Reasoning · Vision · New · 0.10x Credit' }
          ]
        }
      ]
    });
    expect(extractModelOptions(result)).toEqual([
      { value: 'qfmodel', name: 'Qwen3.8-Flash', description: null },
      {
        value: 'dfmodel',
        name: 'DeepSeek-Flash',
        description: 'Reasoning · Vision · New · 0.10x Credit'
      }
    ]);
  });

  it('falls back to models.availableModels when no model select choices exist', () => {
    const result = probe({
      configOptions: [
        { id: 'thought_level', type: 'select', category: 'thought_level', options: [{ value: 'high', name: '高' }] }
      ],
      models: {
        availableModels: [
          { modelId: 'auto', name: 'Auto (default)', description: 'Reasoning · Vision · 0.30x Credit' },
          { modelId: 'auto', name: 'Duplicate', description: null },
          { modelId: '', name: 'Invalid' }
        ],
        currentModelId: 'auto'
      }
    });
    expect(extractModelOptions(result)).toEqual([
      { value: 'auto', name: 'Auto (default)', description: 'Reasoning · Vision · 0.30x Credit' }
    ]);
  });

  it('returns an empty list when neither configOptions nor availableModels declare models', () => {
    expect(extractModelOptions(probe({}))).toEqual([]);
    expect(extractModelOptions(probe({ configOptions: null }))).toEqual([]);
    expect(
      extractModelOptions(
        probe({
          configOptions: [
            { id: 'model', type: 'select', category: 'model', options: [{ value: '   ', name: 'x' }] }
          ],
          models: { availableModels: [], currentModelId: null }
        })
      )
    ).toEqual([]);
  });
});
