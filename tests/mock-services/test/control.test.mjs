import { afterAll, describe, expect, it } from 'vitest';
import { request, startServices, stopAllServices } from './helpers.mjs';

afterAll(stopAllServices);

describe('control endpoints', () => {
  it('POST /__control/mutate (default: all sources) applies deterministic changes to every dataset', async () => {
    const { url } = await startServices();
    const { status, body } = await request(`${url}/__control/mutate`, { method: 'POST' });

    expect(status).toBe(200);
    expect(body).toEqual({
      ok: true,
      mutation: 1,
      timestamp: '2026-12-10T12:00:00.000Z',
      mutated: {
        zentao: {
          addedIds: [108],
          updatedIds: [102],
          timestamp: '2026-12-10T12:00:00.000Z'
        },
        feishu: {
          addedIds: ['rec006'],
          updatedIds: ['rec001'],
          timestamp: '2026-12-10T12:00:00.000Z',
          lastModifiedTime: '1796904000000'
        },
        github: {
          addedIds: [1007],
          addedNumbers: [7],
          updatedIds: [1002],
          updatedNumbers: [2],
          updatedAt: '2026-12-10T12:00:00Z',
          etag: '"mock-etag-2"'
        }
      }
    });

    // All three datasets reflect the mutation.
    const zentao = await request(`${url}/zentao/api.php/v1/executions/1/tasks`, {
      headers: { Token: 'zt-valid-token' }
    });
    expect(zentao.body.total).toBe(8);

    const feishu = await request(
      `${url}/feishu/bitable/v1/apps/appMock001/tables/tblMock001/records/search`,
      { method: 'POST', headers: { Authorization: 'Bearer t-mock-valid' }, body: {} }
    );
    expect(feishu.body.data.total).toBe(6);

    const github = await request(`${url}/github/repos/acme/cotask/issues`, {
      headers: { Authorization: 'Bearer ghp_mocktoken' }
    });
    expect(github.body).toHaveLength(7);
    expect(github.headers.get('etag')).toBe('"mock-etag-2"');

    // A second mutation advances the deterministic clock by one minute.
    const second = await request(`${url}/__control/mutate`, { method: 'POST' });
    expect(second.body.mutation).toBe(2);
    expect(second.body.timestamp).toBe('2026-12-10T12:01:00.000Z');
    expect(second.body.mutated.zentao).toEqual({
      addedIds: [109],
      updatedIds: [102],
      timestamp: '2026-12-10T12:01:00.000Z'
    });
    expect(second.body.mutated.github.etag).toBe('"mock-etag-3"');
  });

  it('POST /__control/reset restores every dataset and mutation numbering', async () => {
    const { url } = await startServices();

    await request(`${url}/__control/mutate`, { method: 'POST' });
    await request(`${url}/__control/mutate`, { method: 'POST' });

    const reset = await request(`${url}/__control/reset`, { method: 'POST' });
    expect(reset.status).toBe(200);
    expect(reset.body).toEqual({ ok: true, reset: true });

    const zentao = await request(`${url}/zentao/api.php/v1/executions/1/tasks`, {
      headers: { Token: 'zt-valid-token' }
    });
    expect(zentao.body.total).toBe(7);
    expect(zentao.body.tasks.find((task) => task.id === 102).name).toBe('修复登录页偶发白屏');
    expect(zentao.body.tasks.some((task) => task.id === 108)).toBe(false);

    const feishu = await request(
      `${url}/feishu/bitable/v1/apps/appMock001/tables/tblMock001/records/search`,
      { method: 'POST', headers: { Authorization: 'Bearer t-mock-valid' }, body: {} }
    );
    expect(feishu.body.data.total).toBe(5);
    expect(feishu.body.data.items[0].fields.Title).toBe('整理本周评审待办');
    expect(feishu.body.data.items[0].last_modified_time).toBe('1796083200000');

    const github = await request(`${url}/github/repos/acme/cotask/issues`, {
      headers: { Authorization: 'Bearer ghp_mocktoken' }
    });
    expect(github.body).toHaveLength(6);
    expect(github.headers.get('etag')).toBe('"mock-etag-1"');
    expect(github.body.find((item) => item.number === 2).title).toBe('补充回归测试用例');

    // Mutation numbering restarts after reset.
    const again = await request(`${url}/__control/mutate`, {
      method: 'POST',
      body: { source: 'zentao' }
    });
    expect(again.body.mutation).toBe(1);
    expect(again.body.mutated).toEqual({
      zentao: {
        addedIds: [108],
        updatedIds: [102],
        timestamp: '2026-12-10T12:00:00.000Z'
      }
    });
  });

  it('supports targeted mutations and rejects unknown sources', async () => {
    const { url } = await startServices();

    const targeted = await request(`${url}/__control/mutate`, {
      method: 'POST',
      body: { source: 'zentao' }
    });
    expect(targeted.status).toBe(200);
    expect(Object.keys(targeted.body.mutated)).toEqual(['zentao']);

    // Other datasets were untouched.
    const github = await request(`${url}/github/repos/acme/cotask/issues`, {
      headers: { Authorization: 'Bearer ghp_mocktoken' }
    });
    expect(github.body).toHaveLength(6);
    expect(github.headers.get('etag')).toBe('"mock-etag-1"');

    const invalid = await request(`${url}/__control/mutate`, {
      method: 'POST',
      body: { source: 'jira' }
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body).toEqual({
      error: 'invalid_source',
      allowed: ['zentao', 'feishu', 'github', 'all']
    });

    const invalidJson = await request(`${url}/__control/mutate`, {
      method: 'POST',
      body: '{bad'
    });
    expect(invalidJson.status).toBe(400);
    expect(invalidJson.body).toEqual({ error: 'invalid_json' });
  });

  it('returns JSON 404 for unknown routes and JSON 405 for wrong methods', async () => {
    const { url } = await startServices();

    const unknown = await request(`${url}/nope`);
    expect(unknown.status).toBe(404);
    expect(unknown.body).toEqual({ error: 'not_found', method: 'GET', path: '/nope' });

    const unknownPost = await request(`${url}/feishu/unknown`, { method: 'POST', body: {} });
    expect(unknownPost.status).toBe(404);
    expect(unknownPost.body).toEqual({
      error: 'not_found',
      method: 'POST',
      path: '/feishu/unknown'
    });

    const wrongControl = await request(`${url}/__control/mutate`);
    expect(wrongControl.status).toBe(405);
    expect(wrongControl.body).toEqual({ error: 'method_not_allowed', allow: 'POST' });

    const wrongGithub = await request(`${url}/github/repos/acme/cotask/issues`, {
      method: 'PUT',
      headers: { Authorization: 'Bearer ghp_mocktoken' },
      body: {}
    });
    expect(wrongGithub.status).toBe(405);
    expect(wrongGithub.body).toEqual({ error: 'method_not_allowed', allow: 'GET' });
  });

  it('serves each instance with isolated in-memory state', async () => {
    const first = await startServices();
    const second = await startServices();
    expect(first.port).not.toBe(second.port);
    expect(first.url).toBe(`http://127.0.0.1:${first.port}`);

    await request(`${first.url}/__control/mutate`, { method: 'POST' });

    const mutated = await request(`${first.url}/zentao/api.php/v1/executions/1/tasks`, {
      headers: { Token: 'zt-valid-token' }
    });
    const pristine = await request(`${second.url}/zentao/api.php/v1/executions/1/tasks`, {
      headers: { Token: 'zt-valid-token' }
    });
    expect(mutated.body.total).toBe(8);
    expect(pristine.body.total).toBe(7);
  });
});
