import { afterAll, describe, expect, it } from 'vitest';
import { request, startServices, stopAllServices } from './helpers.mjs';

afterAll(stopAllServices);

const TASKS_URL = (base) => `${base}/zentao/api.php/v1/my-tasks`;

describe('ZenTao /zentao/api.php/v1/my-tasks', () => {
  it('returns 7 deterministic tasks with pager metadata for the valid token', async () => {
    const { url } = await startServices();
    const { status, body } = await request(TASKS_URL(url), {
      headers: { Token: 'zt-valid-token' }
    });

    expect(status).toBe(200);
    expect(body.pager).toEqual({ total: 7, page: 1, limit: 20, pageCount: 1 });
    expect(body.tasks).toHaveLength(7);
    expect(body.tasks.map((task) => task.id)).toEqual([101, 102, 103, 104, 105, 106, 107]);

    for (const task of body.tasks) {
      expect(typeof task.name).toBe('string');
      expect(typeof task.status).toBe('string');
      expect(typeof task.url).toBe('string');
      expect(typeof task.lastEditedDate).toBe('string');
      if (task.assignedTo !== null) {
        expect(Object.keys(task.assignedTo).sort()).toEqual(['account', 'realname']);
      }
    }

    expect(body.tasks[0]).toEqual({
      id: 101,
      name: '整理本周评审待办',
      status: 'wait',
      assignedTo: { account: 'dev1', realname: '张三' },
      url: 'http://zentao.local/task/101',
      lastEditedDate: '2026-12-01 10:00:00'
    });
    expect(body.tasks[4]).toEqual({
      id: 105,
      name: '清理旧版接口文档',
      status: 'closed',
      assignedTo: null,
      url: 'http://zentao.local/task/105',
      lastEditedDate: '2026-12-03 08:45:00'
    });
    // `since` is accepted but ignored (not required by this mock).
    const withSince = await request(`${TASKS_URL(url)}?since=2099-01-01`, {
      headers: { Token: 'zt-valid-token' }
    });
    expect(withSince.status).toBe(200);
    expect(withSince.body.tasks).toHaveLength(7);
    expect(withSince.body.pager).toEqual({ total: 7, page: 1, limit: 20, pageCount: 1 });
  });

  it('paginates with page/limit (7 tasks, limit=3 -> 3 pages)', async () => {
    const { url } = await startServices();
    const headers = { Token: 'zt-valid-token' };

    const pages = [];
    for (let page = 1; page <= 3; page += 1) {
      const { status, body } = await request(`${TASKS_URL(url)}?page=${page}&limit=3`, { headers });
      expect(status).toBe(200);
      expect(body.pager).toEqual({ total: 7, page, limit: 3, pageCount: 3 });
      pages.push(body.tasks);
    }
    expect(pages.map((tasks) => tasks.map((task) => task.id))).toEqual([
      [101, 102, 103],
      [104, 105, 106],
      [107]
    ]);

    const allIds = pages.flat().map((task) => task.id);
    expect(new Set(allIds).size).toBe(7);

    const beyond = await request(`${TASKS_URL(url)}?page=4&limit=3`, { headers });
    expect(beyond.status).toBe(200);
    expect(beyond.body.tasks).toEqual([]);
    expect(beyond.body.pager).toEqual({ total: 7, page: 4, limit: 3, pageCount: 3 });
  });

  it('returns 401 for missing or invalid tokens', async () => {
    const { url } = await startServices();
    const missing = await request(TASKS_URL(url));
    expect(missing.status).toBe(401);
    expect(missing.body).toEqual({ error: 'unauthorized' });

    const invalid = await request(TASKS_URL(url), { headers: { Token: 'not-valid' } });
    expect(invalid.status).toBe(401);
    expect(invalid.body).toEqual({ error: 'unauthorized' });
  });

  it('returns 429 with Retry-After for rate-limit-token', async () => {
    const { url } = await startServices();
    const { status, headers, body } = await request(TASKS_URL(url), {
      headers: { Token: 'rate-limit-token' }
    });
    expect(status).toBe(429);
    expect(headers.get('retry-after')).toBe('1');
    expect(body).toEqual({ error: 'rate_limited' });
  });

  it('returns a schema-broken 200 payload for schema-error-token', async () => {
    const { url } = await startServices();
    const { status, body } = await request(TASKS_URL(url), {
      headers: { Token: 'schema-error-token' }
    });
    expect(status).toBe(200);
    expect(body).toEqual({ tasks: 'not-an-array', pager: null });
  });

  it('rejects non-GET methods with JSON 405', async () => {
    const { url } = await startServices();
    const { status, body, headers } = await request(TASKS_URL(url), {
      method: 'POST',
      headers: { Token: 'zt-valid-token' },
      body: {}
    });
    expect(status).toBe(405);
    expect(headers.get('allow')).toBe('GET');
    expect(body).toEqual({ error: 'method_not_allowed', allow: 'GET' });
  });
});

describe('ZenTao incremental fetch via control mutate', () => {
  it('adds a new task and updates task 102 with deterministic timestamps', async () => {
    const { url } = await startServices();
    const headers = { Token: 'zt-valid-token' };

    const firstMutate = await request(`${url}/__control/mutate`, {
      method: 'POST',
      body: { source: 'zentao' }
    });
    expect(firstMutate.status).toBe(200);
    expect(firstMutate.body.mutated.zentao).toEqual({
      addedIds: [108],
      updatedIds: [102],
      timestamp: '2026-12-10 12:00:00'
    });

    const afterFirst = await request(TASKS_URL(url), { headers });
    expect(afterFirst.body.pager.total).toBe(8);
    expect(afterFirst.body.tasks.map((task) => task.id)).toEqual([
      101, 102, 103, 104, 105, 106, 107, 108
    ]);
    const added = afterFirst.body.tasks.find((task) => task.id === 108);
    expect(added).toEqual({
      id: 108,
      name: '增量任务 #1',
      status: 'wait',
      assignedTo: { account: 'dev1', realname: '张三' },
      url: 'http://zentao.local/task/108',
      lastEditedDate: '2026-12-10 12:00:00'
    });
    const updated = afterFirst.body.tasks.find((task) => task.id === 102);
    expect(updated.name).toBe('修复登录页偶发白屏（已更新 #1）');
    expect(updated.lastEditedDate).toBe('2026-12-10 12:00:00');

    const secondMutate = await request(`${url}/__control/mutate`, {
      method: 'POST',
      body: { source: 'zentao' }
    });
    expect(secondMutate.body.mutation).toBe(2);
    expect(secondMutate.body.mutated.zentao).toEqual({
      addedIds: [109],
      updatedIds: [102],
      timestamp: '2026-12-10 12:01:00'
    });

    const afterSecond = await request(`${TASKS_URL(url)}?page=3&limit=3`, { headers });
    expect(afterSecond.body.pager).toEqual({ total: 9, page: 3, limit: 3, pageCount: 3 });
    expect(afterSecond.body.tasks.map((task) => task.id)).toEqual([107, 108, 109]);
    expect(afterSecond.body.tasks[2].name).toBe('增量任务 #2');
    expect(afterSecond.body.tasks[2].lastEditedDate).toBe('2026-12-10 12:01:00');
  });
});
