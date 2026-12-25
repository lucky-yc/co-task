import { afterAll, describe, expect, it } from 'vitest';
import { request, startServices, stopAllServices } from './helpers.mjs';

afterAll(stopAllServices);

const TOKEN_URL = (base) => `${base}/feishu/auth/v3/tenant_access_token/internal`;
const SEARCH_URL = (base, tableId = 'tblMock001', appToken = 'appMock001') =>
  `${base}/feishu/bitable/v1/apps/${appToken}/tables/${tableId}/records/search`;

const authHeaders = (token = 't-mock-valid') => ({ Authorization: `Bearer ${token}` });

describe('Feishu tenant_access_token', () => {
  it('issues t-mock-valid for valid-secret', async () => {
    const { url } = await startServices();
    const { status, body } = await request(TOKEN_URL(url), {
      method: 'POST',
      body: { app_id: 'cli_mock', app_secret: 'valid-secret' }
    });
    expect(status).toBe(200);
    expect(body).toEqual({
      code: 0,
      msg: 'ok',
      tenant_access_token: 't-mock-valid',
      expire: 7200
    });
  });

  it('returns 401 for invalid secrets (bad-secret / missing)', async () => {
    const { url } = await startServices();

    const bad = await request(TOKEN_URL(url), {
      method: 'POST',
      body: { app_id: 'cli_mock', app_secret: 'bad-secret' }
    });
    expect(bad.status).toBe(401);
    expect(bad.body).toEqual({ code: 99991663, msg: 'invalid app_secret' });

    const missing = await request(TOKEN_URL(url), { method: 'POST', body: { app_id: 'cli_mock' } });
    expect(missing.status).toBe(401);
    expect(missing.body).toEqual({ code: 99991663, msg: 'invalid app_secret' });
  });

  it('returns 429 with Retry-After for rate-limit-secret', async () => {
    const { url } = await startServices();
    const { status, headers, body } = await request(TOKEN_URL(url), {
      method: 'POST',
      body: { app_id: 'cli_mock', app_secret: 'rate-limit-secret' }
    });
    expect(status).toBe(429);
    expect(headers.get('retry-after')).toBe('1');
    expect(body).toEqual({ code: 99991400, msg: 'rate limited' });
  });

  it('returns 400 invalid_json for a malformed body', async () => {
    const { url } = await startServices();
    const { status, body } = await request(TOKEN_URL(url), { method: 'POST', body: '{bad' });
    expect(status).toBe(400);
    expect(body).toEqual({ error: 'invalid_json' });
  });
});

describe('Feishu bitable records search', () => {
  it('returns 5 deterministic records paginated at max 2 per page', async () => {
    const { url } = await startServices();
    const first = await request(SEARCH_URL(url), {
      method: 'POST',
      headers: authHeaders(),
      body: {}
    });
    expect(first.status).toBe(200);
    expect(first.body.code).toBe(0);
    expect(first.body.msg).toBe('ok');
    expect(first.body.data.total).toBe(5);
    expect(first.body.data.has_more).toBe(true);
    expect(first.body.data.page_token).toBe('pt-2');
    expect(first.body.data.items).toHaveLength(2);
    expect(first.body.data.items[0]).toEqual({
      record_id: 'rec001',
      fields: {
        Title: '整理本周评审待办',
        Status: '待处理',
        Assignee: [{ name: '李四', id: 'ou_1' }],
        DueDate: 1798761600000,
        Link: { link: 'https://example.feishu.cn/record/rec001', text: '查看' }
      },
      last_modified_time: '1796083200000'
    });

    const second = await request(`${SEARCH_URL(url)}?page_token=pt-2`, {
      method: 'POST',
      headers: authHeaders(),
      body: {}
    });
    expect(second.body.data.items.map((item) => item.record_id)).toEqual(['rec003', 'rec004']);
    expect(second.body.data.has_more).toBe(true);
    expect(second.body.data.page_token).toBe('pt-3');

    const third = await request(`${SEARCH_URL(url)}?page_token=pt-3`, {
      method: 'POST',
      headers: authHeaders(),
      body: {}
    });
    expect(third.body.data.items.map((item) => item.record_id)).toEqual(['rec005']);
    expect(third.body.data.has_more).toBe(false);
    expect(third.body.data.page_token).toBeUndefined();
    expect(third.body.data.total).toBe(5);

    const allIds = [
      ...first.body.data.items,
      ...second.body.data.items,
      ...third.body.data.items
    ].map((item) => item.record_id);
    expect(allIds).toEqual(['rec001', 'rec002', 'rec003', 'rec004', 'rec005']);
  });

  it('clamps page_size into [1, 2] and rejects invalid page_token', async () => {
    const { url } = await startServices();

    const onePerPage = await request(`${SEARCH_URL(url)}?page_size=1`, {
      method: 'POST',
      headers: authHeaders(),
      body: {}
    });
    expect(onePerPage.body.data.items.map((item) => item.record_id)).toEqual(['rec001']);
    expect(onePerPage.body.data.page_token).toBe('pt-2');

    const bigPage = await request(`${SEARCH_URL(url)}?page_size=50`, {
      method: 'POST',
      headers: authHeaders(),
      body: {}
    });
    expect(bigPage.body.data.items).toHaveLength(2);

    for (const badToken of ['pt-1', 'abc', 'pt-x']) {
      const bad = await request(`${SEARCH_URL(url)}?page_token=${badToken}`, {
        method: 'POST',
        headers: authHeaders(),
        body: {}
      });
      expect(bad.status, badToken).toBe(400);
      expect(bad.body).toEqual({ code: 1254000, msg: 'invalid page_token' });
    }
  });

  it('returns 401 token expired for missing, expired or unknown bearer tokens', async () => {
    const { url } = await startServices();
    const cases = [
      {},
      { Authorization: 'Bearer t-expired' },
      { Authorization: 'Bearer t-unknown' },
      { Authorization: 'Basic dC1tb2NrLXZhbGlk' },
      { Authorization: 'Bearer ' }
    ];
    for (const headers of cases) {
      const { status, body } = await request(SEARCH_URL(url), { method: 'POST', headers, body: {} });
      expect(status, JSON.stringify(headers)).toBe(401);
      expect(body, JSON.stringify(headers)).toEqual({ code: 99991663, msg: 'token expired' });
    }
  });

  it('returns 429 for bearer t-rate-limit or X-Mock-Mode: rate-limit', async () => {
    const { url } = await startServices();

    const byToken = await request(SEARCH_URL(url), {
      method: 'POST',
      headers: authHeaders('t-rate-limit'),
      body: {}
    });
    expect(byToken.status).toBe(429);
    expect(byToken.headers.get('retry-after')).toBe('1');
    expect(byToken.body).toEqual({ code: 1254290, msg: 'too many requests' });

    const byHeader = await request(SEARCH_URL(url), {
      method: 'POST',
      headers: { ...authHeaders(), 'X-Mock-Mode': 'rate-limit' },
      body: {}
    });
    expect(byHeader.status).toBe(429);
    expect(byHeader.headers.get('retry-after')).toBe('1');
    expect(byHeader.body).toEqual({ code: 1254290, msg: 'too many requests' });
  });

  it('returns a schema-broken 200 payload for t-schema-error', async () => {
    const { url } = await startServices();
    const { status, body } = await request(SEARCH_URL(url), {
      method: 'POST',
      headers: authHeaders('t-schema-error'),
      body: {}
    });
    expect(status).toBe(200);
    expect(body).toEqual({ code: 0, data: { items: 'oops' } });
  });

  it('returns 404 table not found for tableId bad-table', async () => {
    const { url } = await startServices();
    const { status, body } = await request(SEARCH_URL(url, 'bad-table'), {
      method: 'POST',
      headers: authHeaders(),
      body: {}
    });
    expect(status).toBe(404);
    expect(body).toEqual({ code: 1254040, msg: 'table not found' });

    // Other appToken/tableId combinations are accepted verbatim.
    const other = await request(SEARCH_URL(url, 'tblOther', 'appOther'), {
      method: 'POST',
      headers: authHeaders(),
      body: {}
    });
    expect(other.status).toBe(200);
    expect(other.body.data.total).toBe(5);
  });

  it('appends record rec006 and updates rec001 after control mutate', async () => {
    const { url } = await startServices();
    const mutated = await request(`${url}/__control/mutate`, {
      method: 'POST',
      body: { source: 'feishu' }
    });
    expect(mutated.body.mutated.feishu).toEqual({
      addedIds: ['rec006'],
      updatedIds: ['rec001'],
      timestamp: '2026-12-10T12:00:00.000Z',
      lastModifiedTime: '1796904000000'
    });

    const first = await request(SEARCH_URL(url), {
      method: 'POST',
      headers: authHeaders(),
      body: {}
    });
    expect(first.body.data.total).toBe(6);
    expect(first.body.data.items[0].record_id).toBe('rec001');
    expect(first.body.data.items[0].fields.Title).toBe('整理本周评审待办（已更新 #1）');
    expect(first.body.data.items[0].last_modified_time).toBe('1796904000000');

    const third = await request(`${SEARCH_URL(url)}?page_token=pt-3`, {
      method: 'POST',
      headers: authHeaders(),
      body: {}
    });
    expect(third.body.data.items.map((item) => item.record_id)).toEqual(['rec005', 'rec006']);
    expect(third.body.data.has_more).toBe(false);
    expect(third.body.data.items[1]).toEqual({
      record_id: 'rec006',
      fields: {
        Title: '增量多维表格记录 #1',
        Status: '待处理',
        Assignee: [{ name: '李四', id: 'ou_1' }],
        DueDate: 1798761600000,
        Link: { link: 'https://example.feishu.cn/record/rec006', text: '查看' }
      },
      last_modified_time: '1796904000000'
    });
  });

  it('rejects non-POST methods with JSON 405', async () => {
    const { url } = await startServices();
    const { status, body, headers } = await request(SEARCH_URL(url));
    expect(status).toBe(405);
    expect(headers.get('allow')).toBe('POST');
    expect(body).toEqual({ error: 'method_not_allowed', allow: 'POST' });
  });
});
