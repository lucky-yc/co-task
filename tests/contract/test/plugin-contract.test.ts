import { describe, expect, it } from 'vitest';
import {
  PLUGIN_API_VERSION,
  assertDataSourcePlugin,
  validateDataSourceManifest,
  type DataSourcePlugin
} from '@cotask/plugin-sdk';
import { manifest as zentaoManifest, plugin as zentaoPlugin } from '@cotask/plugin-zentao';
import {
  manifest as feishuManifest,
  plugin as feishuPlugin
} from '@cotask/plugin-feishu-bitable';
import {
  manifest as githubManifest,
  plugin as githubPlugin
} from '@cotask/plugin-github-issues';
import {
  manifest as demoManifest,
  plugin as demoPlugin
} from '../../../packages/plugin-sdk/example/demo-source-plugin.js';

describe('@cotask/plugin-sdk frozen v1 contract', () => {
  it('exposes the frozen api version and validation helpers', () => {
    expect(PLUGIN_API_VERSION).toBe(1);
    expect(typeof validateDataSourceManifest).toBe('function');
    expect(typeof assertDataSourcePlugin).toBe('function');
  });

  it('validates all built-in data source manifests against the v1 schema', () => {
    const manifests = [zentaoManifest, feishuManifest, githubManifest, demoManifest];
    expect(manifests.map((manifest) => manifest.id)).toEqual([
      'zentao',
      'feishu-bitable',
      'github-issues',
      'demo-source'
    ]);
    for (const manifest of manifests) {
      const parsed = validateDataSourceManifest(manifest);
      expect(parsed.apiVersion).toBe(PLUGIN_API_VERSION);
      expect(parsed.readOnly).toBe(true);
      expect(parsed.entry).toBe('dist/index.js');
      expect(parsed.poll.defaultIntervalSec).toBeGreaterThanOrEqual(parsed.poll.minIntervalSec);
      for (const secret of parsed.permissions.secrets) {
        expect(parsed.configSchema.properties[secret]?.secret).toBe(true);
      }
    }
  });

  it('exposes built-in plugins implementing testConnection and pull', () => {
    const plugins: DataSourcePlugin[] = [zentaoPlugin, feishuPlugin, githubPlugin, demoPlugin];
    for (const candidate of plugins) {
      expect(assertDataSourcePlugin(candidate)).toBe(candidate);
      expect(typeof candidate.testConnection).toBe('function');
      expect(typeof candidate.pull).toBe('function');
    }
  });
});
