import { afterAll, describe, expect, it } from 'vitest';
import { parseLinkHeader, request, startServices, stopAllServices } from './helpers.mjs';

afterAll(stopAllServices);

const issuesUrl = (base, owner = 'acme', repo = 'cotast') =>
  `${base}/github/repos/${owner}/${repo}/issues`;

const authHeaders = (token = 'ghp_mocktoken', extra = {}) => ({
  Authorization: `Bearer ${token}`,
  Accept: 'application/vnd.github+json',
  ...extra
});

describe('GitHub issues list', () => {
  it('returns 6 deterministic items (5 issues + 1 PR) with ETag and no Link on a single page', async () => {
    const { url } = await startServices();
    const { status, headers, body } = await request(issuesUrl(url), { headers: authHeaders() });

    expect(status).toBe(200);
    expect(headers.get('etag')).toBe('"mock-etag-1"');
    expect(headers.get('link')).toBeNull();
    expect(body).toHaveLength(6);
    expect(body.map((item) => item.id)).toEqual([1001, 1002, 1003, 1004, 1005, 1006]);
    expect(body.map((item) => item.number)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(body.every((item) => item.state === 'open')).toBe(true);

    expect(body[0]).toEqual({
      id: 1001,
      number: 1,
      title: '修复登录页偶发白屏',
      state: 'open',
      html_url: 'https://github.com/acme/cotast/issues/1',
      updated_at: '2026-12-01T08:00:00Z',
      assignee: { login: 'dev1' },
      labels: [{ name: 'bug' }, { name: 'p1' }]
    });
    expect('pull_request' in body[0]).toBe(false);

    expect(body[2].assignee).toBeNull();
    expect(body[2].labels).toEqual([{ name: 'docs' }]);

    // Item #5 is the pull request: has pull_request.url and a /pull/ html_url.
    expect(body[4]).toEqual({
      id: 1005,
      number: 5,
      title: 'chore: 升级依赖版本',
      state: 'open',
      html_url: 'https://github.com/acme/cotast/pull/5',
      updated_at: '2026-12-03T10:00:00Z',
      assignee: { login: 'dev1' },
      labels: [{ name: 'deps' }],
      pull_request: { url: 'https://api.github.com/repos/acme/cotast/pulls/5' }
    });
    expect(body.filter((item) => 'pull_request' in item)).toHaveLength(1);
  });

  it('paginates with per_page=2 across 3 pages and emits absolute Link headers', async () => {
    const { url, port } = await startServices();
    const base = `http://127.0.0.1:${port}`;

    const first = await request(`${issuesUrl(url)}?per_page=2`, { headers: authHeaders() });
    expect(first.status).toBe(200);
    expect(first.body.map((item) => item.number)).toEqual([1, 2]);
    const links1 = parseLinkHeader(first.headers.get('link'));
    expect(Object.keys(links1).sort()).toEqual(['last', 'next']);
    expect(links1.next).toBe(
      `${base}/github/repos/acme/cotast/issues?state=open&per_page=2&page=2`
    );
    expect(links1.last).toBe(
      `${base}/github/repos/acme/cotast/issues?state=open&per_page=2&page=3`
    );

    const second = await request(links1.next, { headers: authHeaders() });
    expect(second.body.map((item) => item.number)).toEqual([3, 4]);
    const links2 = parseLinkHeader(second.headers.get('link'));
    expect(Object.keys(links2).sort()).toEqual(['first', 'last', 'next', 'prev']);
    expect(links2.next).toContain('page=3');
    expect(links2.last).toContain('page=3');
    expect(links2.prev).toContain('page=1');
    expect(links2.first).toContain('page=1');

    const third = await request(links2.next, { headers: authHeaders() });
    expect(third.body.map((item) => item.number)).toEqual([5, 6]);
    const links3 = parseLinkHeader(third.headers.get('link'));
    expect(Object.keys(links3).sort()).toEqual(['first', 'prev']);
    expect(links3.prev).toContain('page=2');
    expect(links3.first).toContain('page=1');

    const all = [...first.body, ...second.body, ...third.body];
    expect(all.map((item) => item.number)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(new Set(all.map((item) => item.id)).size).toBe(6);
  });

  it('filters by state and since (inclusive, on updated_at)', async () => {
    const { url } = await startServices();
    const headers = authHeaders();

    const closed = await request(`${issuesUrl(url)}?state=closed`, { headers });
    expect(closed.status).toBe(200);
    expect(closed.body).toEqual([]);

    const allStates = await request(`${issuesUrl(url)}?state=all`, { headers });
    expect(allStates.body).toHaveLength(6);

    const invalidState = await request(`${issuesUrl(url)}?state=weird`, { headers });
    expect(invalidState.status).toBe(422);

    const sinceDay3 = await request(
      `${issuesUrl(url)}?since=${encodeURIComponent('2026-12-03T00:00:00Z')}`,
      { headers }
    );
    expect(sinceDay3.status).toBe(200);
    expect(sinceDay3.body.map((item) => item.number)).toEqual([5, 6]);

    // Boundary: updated_at === since is included.
    const exact = await request(
      `${issuesUrl(url)}?since=${encodeURIComponent('2026-12-02T09:00:00Z')}`,
      { headers }
    );
    expect(exact.body.map((item) => item.number)).toEqual([3, 4, 5, 6]);

    const paginatedSince = await request(
      `${issuesUrl(url)}?per_page=1&since=${encodeURIComponent('2026-12-03T00:00:00Z')}`,
      { headers }
    );
    expect(paginatedSince.body.map((item) => item.number)).toEqual([5]);
    const sinceLinks = parseLinkHeader(paginatedSince.headers.get('link'));
    expect(Object.keys(sinceLinks).sort()).toEqual(['last', 'next']);
    expect(sinceLinks.next).toContain('per_page=1');
    expect(sinceLinks.next).toContain('page=2');
    expect(sinceLinks.next).toContain('since=');
    expect(sinceLinks.last).toContain('page=2');
    const secondSince = await request(sinceLinks.next, { headers });
    expect(secondSince.body.map((item) => item.number)).toEqual([6]);
    const secondSinceLinks = parseLinkHeader(secondSince.headers.get('link'));
    expect(Object.keys(secondSinceLinks).sort()).toEqual(['first', 'prev']);
    expect(secondSinceLinks.prev).toContain('page=1');
  });

  it('returns 304 with empty body when If-None-Match matches the current ETag', async () => {
    const { url } = await startServices();
    const headers = authHeaders();

    const initial = await request(issuesUrl(url), { headers });
    const etag = initial.headers.get('etag');
    expect(etag).toBe('"mock-etag-1"');

    const notModified = await request(issuesUrl(url), {
      headers: { ...headers, 'If-None-Match': etag }
    });
    expect(notModified.status).toBe(304);
    expect(notModified.text).toBe('');
    expect(notModified.headers.get('etag')).toBe(etag);

    const weak = await request(issuesUrl(url), {
      headers: { ...headers, 'If-None-Match': `W/${etag}` }
    });
    expect(weak.status).toBe(304);

    const wildcard = await request(issuesUrl(url), {
      headers: { ...headers, 'If-None-Match': '*' }
    });
    expect(wildcard.status).toBe(304);

    const stale = await request(issuesUrl(url), {
      headers: { ...headers, 'If-None-Match': '"mock-etag-0"' }
    });
    expect(stale.status).toBe(200);
    expect(stale.body).toHaveLength(6);
  });

  it('returns 401 for missing or bad-token credentials', async () => {
    const { url } = await startServices();

    const cases = [
      {},
      { Authorization: 'Bearer bad-token' },
      { Authorization: 'token ghp_mocktoken' },
      { Accept: 'application/vnd.github+json' }
    ];
    for (const headers of cases) {
      const { status, body } = await request(issuesUrl(url), { headers });
      expect(status, JSON.stringify(headers)).toBe(401);
      expect(body, JSON.stringify(headers)).toEqual({ message: 'Bad credentials' });
    }
  });

  it('returns 429 with rate limit headers for rate-limit-token', async () => {
    const { url } = await startServices();
    const { status, headers, body } = await request(issuesUrl(url), {
      headers: authHeaders('rate-limit-token')
    });
    expect(status).toBe(429);
    expect(headers.get('retry-after')).toBe('1');
    expect(headers.get('x-ratelimit-remaining')).toBe('0');
    expect(body).toEqual({ message: 'API rate limit exceeded' });
  });

  it('returns a schema-broken 200 payload for schema-error-token', async () => {
    const { url } = await startServices();
    const { status, body } = await request(issuesUrl(url), {
      headers: authHeaders('schema-error-token')
    });
    expect(status).toBe(200);
    expect(body).toEqual({ oops: true });
  });

  it('returns 404 Not Found for missing/repo', async () => {
    const { url } = await startServices();
    const notFound = await request(issuesUrl(url, 'missing', 'repo'), {
      headers: authHeaders()
    });
    expect(notFound.status).toBe(404);
    expect(notFound.body).toEqual({ message: 'Not Found' });

    const otherMissing = await request(issuesUrl(url, 'missing', 'other'), {
      headers: authHeaders()
    });
    expect(otherMissing.status).toBe(200);
    expect(otherMissing.body).toHaveLength(6);
  });

  it('rejects invalid since values and non-GET methods', async () => {
    const { url } = await startServices();
    const badSince = await request(`${issuesUrl(url)}?since=not-a-date`, {
      headers: authHeaders()
    });
    expect(badSince.status).toBe(400);
    expect(badSince.body).toEqual({ message: 'Invalid since parameter' });

    const wrongMethod = await request(issuesUrl(url), {
      method: 'POST',
      headers: authHeaders(),
      body: {}
    });
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.body).toEqual({ error: 'method_not_allowed', allow: 'GET' });
  });
});

describe('GitHub incremental fetch via control mutate', () => {
  it('adds issue #7, updates #2, bumps ETag and makes since=2026-12-05 see both changes', async () => {
    const { url } = await startServices();
    const headers = authHeaders();

    const mutated = await request(`${url}/__control/mutate`, {
      method: 'POST',
      body: { source: 'github' }
    });
    expect(mutated.status).toBe(200);
    expect(mutated.body.mutated.github).toEqual({
      addedIds: [1007],
      addedNumbers: [7],
      updatedIds: [1002],
      updatedNumbers: [2],
      updatedAt: '2026-12-10T12:00:00Z',
      etag: '"mock-etag-2"'
    });

    const list = await request(`${issuesUrl(url)}?per_page=100`, { headers });
    expect(list.headers.get('etag')).toBe('"mock-etag-2"');
    expect(list.body).toHaveLength(7);

    const updated = list.body.find((item) => item.number === 2);
    expect(updated.title).toBe('补充回归测试用例（已更新 #1）');
    expect(updated.updated_at).toBe('2026-12-10T12:00:00Z');

    const added = list.body.find((item) => item.number === 7);
    expect(added).toEqual({
      id: 1007,
      number: 7,
      title: '增量 Issue #1',
      state: 'open',
      html_url: 'https://github.com/acme/cotast/issues/7',
      updated_at: '2026-12-10T12:00:00Z',
      assignee: { login: 'dev1' },
      labels: [{ name: 'incremental' }]
    });

    // Old ETag is now stale.
    const stale = await request(issuesUrl(url), {
      headers: { ...headers, 'If-None-Match': '"mock-etag-1"' }
    });
    expect(stale.status).toBe(200);
    expect(stale.body).toHaveLength(7);

    const fresh = await request(issuesUrl(url), {
      headers: { ...headers, 'If-None-Match': '"mock-etag-2"' }
    });
    expect(fresh.status).toBe(304);

    // Incremental poll using since sees exactly the updated + added items.
    const incremental = await request(
      `${issuesUrl(url)}?since=${encodeURIComponent('2026-12-05T00:00:00Z')}`,
      { headers }
    );
    expect(incremental.status).toBe(200);
    expect(incremental.body.map((item) => item.number)).toEqual([2, 7]);
    expect(incremental.headers.get('etag')).toBe('"mock-etag-2"');
  });
});
