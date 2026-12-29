import { afterAll, describe, expect, it } from 'vitest';
import { request, startServices, stopAllServices } from './helpers.mjs';

afterAll(stopAllServices);

const API = (base) => `${base}/zentao/api.php/v1`;
const TOKENS_URL = (base) => `${API(base)}/tokens`;
const USER_URL = (base) => `${API(base)}/user`;
const TASKS_URL = (base, executionId = '1') => `${API(base)}/executions/${executionId}/tasks`;
const AUDIT_URL = (base) => `${base}/__control/zentao-audit`;

describe('ZenTao v1 POST /zentao/api.php/v1/tokens', () => {
  it('exchanges mock credentials for a token and rejects invalid credentials', async () => {
    const { url } = await startServices();
    const ok = await request(TOKENS_URL(url), {
      method: 'POST',
      body: { account: 'mock-user', password: 'mock-pass' }
    });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ token: 'zt-valid-token' });

    const bad = await request(TOKENS_URL(url), {
      method: 'POST',
      body: { account: 'mock-user', password: 'wrong' }
    });
    expect(bad.status).toBe(401);
    expect(bad.body).toEqual({ error: 'invalid_credentials' });
    expect(bad.text).not.toContain('wrong');
    expect(bad.text).not.toContain('mock-pass');

    const wrongMethod = await request(TOKENS_URL(url));
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get('allow')).toBe('POST');
  });

  it('records only method and path in the audit log (no headers/body/token)', async () => {
    const { url } = await startServices();
    await request(TOKENS_URL(url), {
      method: 'POST',
      body: { account: 'mock-user', password: 'mock-pass' }
    });
    const audit = await request(AUDIT_URL(url));
    expect(audit.status).toBe(200);
    expect(audit.body.requests).toEqual([{ method: 'POST', path: '/zentao/api.php/v1/tokens' }]);
    expect(audit.text).not.toContain('mock-pass');
    expect(audit.text).not.toContain('zt-valid-token');
  });
});

describe('ZenTao v1 GET /zentao/api.php/v1/user', () => {
  it('returns the current user profile for a valid token', async () => {
    const { url } = await startServices();
    const { status, body, text } = await request(USER_URL(url), {
      headers: { Token: 'zt-valid-token' }
    });
    expect(status).toBe(200);
    expect(body).toEqual({
      profile: { id: 1, account: 'mock-user', realname: '模拟用户' }
    });
    expect(text).not.toContain('zt-valid-token');
  });

  it('rejects missing or invalid tokens and non-GET methods', async () => {
    const { url } = await startServices();
    const missing = await request(USER_URL(url));
    expect(missing.status).toBe(401);
    expect(missing.body).toEqual({ error: 'unauthorized' });

    const invalid = await request(USER_URL(url), { headers: { Token: 'not-valid' } });
    expect(invalid.status).toBe(401);
    expect(invalid.body).toEqual({ error: 'unauthorized' });

    const wrongMethod = await request(USER_URL(url), {
      method: 'POST',
      headers: { Token: 'zt-valid-token' }
    });
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get('allow')).toBe('GET');
  });

  it('returns 429 for rate-limit-token and a broken profile for schema-error-token', async () => {
    const { url } = await startServices();
    const limited = await request(USER_URL(url), { headers: { Token: 'rate-limit-token' } });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('1');
    expect(limited.body).toEqual({ error: 'rate_limited' });

    const broken = await request(USER_URL(url), { headers: { Token: 'schema-error-token' } });
    expect(broken.status).toBe(200);
    expect(broken.body).toEqual({ profile: {} });
  });
});

describe('ZenTao v1 GET /zentao/api.php/v1/tasks (assignedTo)', () => {
  it('serves my assigned tasks by assignedTo account and requires search=1&assignedTo', async () => {
    const { url } = await startServices();
    const headers = { Token: 'zt-valid-token' };
    const mine = await request(
      `${API(url)}/tasks?search=1&assignedTo=mock-user&page=1&limit=20`,
      { headers }
    );
    expect(mine.status).toBe(200);
    expect(mine.body.total).toBe(3);
    expect(mine.body.tasks).toHaveLength(3);
    expect(mine.body.tasks.map((task) => task.id)).toEqual([101, 102, 107]);

    const other = await request(`${API(url)}/tasks?search=1&assignedTo=dev2&page=1&limit=20`, {
      headers
    });
    expect(other.status).toBe(200);
    expect(other.body.total).toBe(2);
    expect(other.body.tasks.map((task) => task.id)).toEqual([103, 104]);

    const paged = await request(`${API(url)}/tasks?search=1&assignedTo=mock-user&page=2&limit=2`, {
      headers
    });
    expect(paged.status).toBe(200);
    expect(paged.body.page).toBe(2);
    expect(paged.body.total).toBe(3);
    expect(paged.body.tasks.map((task) => task.id)).toEqual([107]);

    const missingSearch = await request(`${API(url)}/tasks?assignedTo=mock-user`, { headers });
    expect(missingSearch.status).toBe(400);
    expect(missingSearch.body).toEqual({ error: 'invalid_query' });

    const missingAssignedTo = await request(`${API(url)}/tasks?search=1`, { headers });
    expect(missingAssignedTo.status).toBe(400);
    expect(missingAssignedTo.body).toEqual({ error: 'invalid_query' });
  });

  it('filters my tasks by comma-separated status and rejects invalid status values', async () => {
    const { url } = await startServices();
    const headers = { Token: 'zt-valid-token' };

    const waiting = await request(`${API(url)}/tasks?search=1&assignedTo=mock-user&status=wait`, { headers });
    expect(waiting.status).toBe(200);
    expect(waiting.body.total).toBe(2);
    expect(waiting.body.tasks.map((task) => task.id)).toEqual([101, 107]);

    const active = await request(`${API(url)}/tasks?search=1&assignedTo=mock-user&status=wait,%20doing&page=1&limit=20`, {
      headers
    });
    expect(active.status).toBe(200);
    expect(active.body.total).toBe(3);
    expect(active.body.tasks.map((task) => task.id)).toEqual([101, 102, 107]);

    const paged = await request(`${API(url)}/tasks?search=1&assignedTo=mock-user&status=wait,doing&page=2&limit=2`, {
      headers
    });
    expect(paged.status).toBe(200);
    expect(paged.body.total).toBe(3);
    expect(paged.body.tasks.map((task) => task.id)).toEqual([107]);

    for (const status of ['bogus', 'wait,bogus', '']) {
      const invalid = await request(`${API(url)}/tasks?search=1&assignedTo=mock-user&status=${status}`, { headers });
      expect(invalid.status).toBe(400);
      expect(invalid.body).toEqual({ error: 'invalid_status' });
    }
  });
});

describe('ZenTao v1 GET /zentao/api.php/v1/executions/:id/tasks', () => {
  it('returns 7 deterministic v1 tasks with object assignees and ISO dates', async () => {
    const { url } = await startServices();
    const { status, body } = await request(TASKS_URL(url), {
      headers: { Token: 'zt-valid-token' }
    });

    expect(status).toBe(200);
    expect(body.page).toBe(1);
    expect(body.total).toBe(7);
    expect(body.limit).toBe(20);
    expect(body.tasks).toHaveLength(7);
    expect(body.tasks.map((task) => task.id)).toEqual([101, 102, 103, 104, 105, 106, 107]);

    for (const task of body.tasks) {
      expect(typeof task.name).toBe('string');
      expect(typeof task.status).toBe('string');
      expect(typeof task.lastEditedDate).toBe('string');
      expect(task.lastEditedDate).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(task.url).toBeUndefined();
      if (task.assignedTo !== null) {
        expect(Object.keys(task.assignedTo).sort()).toEqual(['account', 'realname']);
        expect(task.assignedToRealName).toBe(task.assignedTo.realname);
      } else {
        expect(task.assignedToRealName).toBeNull();
      }
    }

    expect(body.tasks[0]).toMatchObject({
      id: 101,
      name: '整理本周评审待办',
      status: 'wait',
      type: 'task',
      execution: 1,
      assignedTo: { account: 'mock-user', realname: '张三' },
      assignedToRealName: '张三',
      lastEditedDate: '2026-12-01T10:00:00.000Z'
    });
    expect(body.tasks[4]).toMatchObject({
      id: 105,
      name: '清理旧版接口文档',
      status: 'closed',
      assignedTo: null,
      assignedToRealName: null
    });
    // `since` is ignored by the mock (client filters incrementally).
    const withSince = await request(`${TASKS_URL(url)}?since=2099-01-01`, {
      headers: { Token: 'zt-valid-token' }
    });
    expect(withSince.status).toBe(200);
    expect(withSince.body.tasks).toHaveLength(7);
  });

  it('paginates with page/limit (7 tasks, limit=3 -> 3 pages)', async () => {
    const { url } = await startServices();
    const headers = { Token: 'zt-valid-token' };

    const pages = [];
    for (let page = 1; page <= 3; page += 1) {
      const { status, body } = await request(`${TASKS_URL(url)}?page=${page}&limit=3`, { headers });
      expect(status).toBe(200);
      expect(body.page).toBe(page);
      expect(body.total).toBe(7);
      expect(body.limit).toBe(3);
      pages.push(body.tasks);
    }
    expect(pages.map((tasks) => tasks.map((task) => task.id))).toEqual([
      [101, 102, 103],
      [104, 105, 106],
      [107]
    ]);

    const beyond = await request(`${TASKS_URL(url)}?page=4&limit=3`, { headers });
    expect(beyond.status).toBe(200);
    expect(beyond.body.tasks).toEqual([]);
    expect(beyond.body.total).toBe(7);
  });

  it('filters execution tasks by comma-separated status and rejects invalid status values', async () => {
    const { url } = await startServices();
    const headers = { Token: 'zt-valid-token' };

    const active = await request(`${TASKS_URL(url)}?status=wait,doing&page=1&limit=20`, { headers });
    expect(active.status).toBe(200);
    expect(active.body.total).toBe(5);
    expect(active.body.tasks.map((task) => task.id)).toEqual([101, 102, 103, 106, 107]);

    const paged = await request(`${TASKS_URL(url)}?status=wait,doing&page=2&limit=2`, { headers });
    expect(paged.status).toBe(200);
    expect(paged.body.total).toBe(5);
    expect(paged.body.tasks.map((task) => task.id)).toEqual([103, 106]);

    const done = await request(`${TASKS_URL(url)}?status=done`, { headers });
    expect(done.status).toBe(200);
    expect(done.body.total).toBe(1);
    expect(done.body.tasks.map((task) => task.id)).toEqual([104]);

    const invalid = await request(`${TASKS_URL(url)}?status=wait,invalid`, { headers });
    expect(invalid.status).toBe(400);
    expect(invalid.body).toEqual({ error: 'invalid_status' });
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
    expect(body).toEqual({ tasks: 'not-an-array' });
  });

  it('rejects non-GET business requests with 405, records them, and leaves state untouched', async () => {
    const { url } = await startServices();
    // Reset audit before asserting.
    await request(`${url}/__control/reset`, { method: 'POST' });

    const before = await request(TASKS_URL(url), { headers: { Token: 'zt-valid-token' } });
    expect(before.body.total).toBe(7);

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const reply = await request(`${TASKS_URL(url)}/101`, {
        method,
        headers: { Token: 'zt-valid-token' },
        body: { name: 'must-not-write' }
      });
      expect(reply.status).toBe(405);
      expect(reply.headers.get('allow')).toBe('GET');
      expect(reply.body).toEqual({ error: 'method_not_allowed', allow: 'GET' });
    }

    const after = await request(TASKS_URL(url), { headers: { Token: 'zt-valid-token' } });
    expect(after.body.total).toBe(7);
    expect(after.body.tasks[0].name).toBe('整理本周评审待办');

    const audit = await request(AUDIT_URL(url));
    const writes = audit.body.requests.filter((entry) => entry.method !== 'GET' && entry.path !== '/zentao/api.php/v1/tokens');
    expect(writes).toHaveLength(4);
    expect(writes.every((entry) => entry.method !== 'GET')).toBe(true);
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
      timestamp: '2026-12-10T12:00:00.000Z'
    });

    const afterFirst = await request(TASKS_URL(url), { headers });
    expect(afterFirst.body.total).toBe(8);
    expect(afterFirst.body.tasks.map((task) => task.id)).toEqual([
      101, 102, 103, 104, 105, 106, 107, 108
    ]);
    const added = afterFirst.body.tasks.find((task) => task.id === 108);
    expect(added).toMatchObject({
      id: 108,
      name: '增量任务 #1',
      status: 'wait',
      assignedTo: { account: 'dev1', realname: '张三' },
      assignedToRealName: '张三',
      lastEditedDate: '2026-12-10T12:00:00.000Z'
    });
    const updated = afterFirst.body.tasks.find((task) => task.id === 102);
    expect(updated.name).toBe('修复登录页偶发白屏（已更新 #1）');
    expect(updated.lastEditedDate).toBe('2026-12-10T12:00:00.000Z');

    const secondMutate = await request(`${url}/__control/mutate`, {
      method: 'POST',
      body: { source: 'zentao' }
    });
    expect(secondMutate.body.mutation).toBe(2);
    expect(secondMutate.body.mutated.zentao).toEqual({
      addedIds: [109],
      updatedIds: [102],
      timestamp: '2026-12-10T12:01:00.000Z'
    });

    const afterSecond = await request(`${TASKS_URL(url)}?page=3&limit=3`, { headers });
    expect(afterSecond.body.total).toBe(9);
    expect(afterSecond.body.tasks.map((task) => task.id)).toEqual([107, 108, 109]);
    expect(afterSecond.body.tasks[2].name).toBe('增量任务 #2');
    expect(afterSecond.body.tasks[2].lastEditedDate).toBe('2026-12-10T12:01:00.000Z');
  });
});
