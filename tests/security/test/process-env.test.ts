import { describe, expect, it } from 'vitest';
import {
  buildSanitizedEnv,
  isSensitiveEnvName
} from '../../../packages/acp-host/src/process-utils.js';

function withEnv<T>(entries: Record<string, string>, run: () => T): T {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(entries)) {
    previous.set(key, process.env[key]);
    process.env[key] = value;
  }
  try {
    return run();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

describe('security: Agent process environment sanitization', () => {
  it('recognizes secret-looking environment names', () => {
    for (const name of [
      'OPENAI_API_KEY',
      'GITHUB_TOKEN',
      'MY_SECRET',
      'DB_PASSWORD',
      'SSH_PASSPHRASE',
      'AWS_SECRET_ACCESS_KEY',
      'AWS_ACCESS_KEY_ID',
      'CLIENT_CREDENTIAL',
      'APP_PRIVATE_KEY',
      'COTASK_SESSION_TOKEN',
      'COTASK_RPC_URL'
    ]) {
      expect(isSensitiveEnvName(name), name).toBe(true);
    }
    for (const name of ['PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'LANG', 'NODE_ENV']) {
      expect(isSensitiveEnvName(name), name).toBe(false);
    }
  });

  it('strips inherited secret and COTASK_ variables while keeping explicit Agent env entries', () => {
    const env = withEnv(
      {
        COTASK_SESSION_TOKEN: 'inherited-token',
        OPENAI_API_KEY: 'inherited-key',
        GITHUB_TOKEN: 'inherited-gh',
        DB_PASSWORD: 'inherited-password',
        COTASK_SAFE_LOOKING: 'still-internal',
        SECURITY_TEST_SAFE: 'kept'
      },
      () =>
        buildSanitizedEnv([
          { name: 'AGENT_REQUESTED_VAR', value: 'requested' },
          { name: 'DB_PASSWORD', value: 'explicit-override' }
        ])
    );
    expect(env.COTASK_SESSION_TOKEN).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.COTASK_SAFE_LOOKING).toBeUndefined();
    expect(env.SECURITY_TEST_SAFE).toBe('kept');
    expect(env.AGENT_REQUESTED_VAR).toBe('requested');
    expect(env.DB_PASSWORD).toBe('explicit-override');
    if (process.env.PATH !== undefined) expect(env.PATH).toBe(process.env.PATH);
  });
});
