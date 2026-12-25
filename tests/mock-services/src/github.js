import { bearerToken, clamp, headerValue, methodNotAllowed, parseIntParam, sendEmpty, sendJson } from './http.js';

export const GITHUB_VALID_TOKEN = 'ghp_mocktoken';
export const GITHUB_RATE_LIMIT_TOKEN = 'rate-limit-token';
export const GITHUB_SCHEMA_ERROR_TOKEN = 'schema-error-token';

function etagMatches(header, etag) {
  if (typeof header !== 'string') {
    return false;
  }
  return header.split(',').some((part) => {
    const value = part.trim();
    return value === '*' || value === etag || value === `W/${etag}`;
  });
}

function toWireIssue(issue, owner, repo) {
  const htmlBase = `https://github.com/${owner}/${repo}`;
  const wire = {
    id: issue.id,
    number: issue.number,
    title: issue.title,
    state: issue.state,
    html_url: issue.isPullRequest
      ? `${htmlBase}/pull/${issue.number}`
      : `${htmlBase}/issues/${issue.number}`,
    updated_at: issue.updated_at,
    assignee: issue.assignee ? { login: issue.assignee.login } : null,
    labels: issue.labels.map((label) => ({ name: label.name }))
  };
  if (issue.isPullRequest) {
    wire.pull_request = {
      url: `https://api.github.com/repos/${owner}/${repo}/pulls/${issue.number}`
    };
  }
  return wire;
}

function buildLinkHeader({ base, owner, repo, state, perPage, page, lastPage, since }) {
  const make = (targetPage) => {
    const params = new URLSearchParams();
    params.set('state', state);
    params.set('per_page', String(perPage));
    params.set('page', String(targetPage));
    if (since !== null) {
      params.set('since', since);
    }
    return `${base}/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?${params.toString()}`;
  };
  const parts = [];
  if (page < lastPage) {
    parts.push(`<${make(page + 1)}>; rel="next"`);
    parts.push(`<${make(lastPage)}>; rel="last"`);
  }
  if (page > 1) {
    parts.push(`<${make(Math.min(page - 1, lastPage))}>; rel="prev"`);
    parts.push(`<${make(1)}>; rel="first"`);
  }
  return parts.length > 0 ? parts.join(', ') : null;
}

/**
 * GET /github/repos/{owner}/{repo}/issues?state&per_page&page&since
 * Headers: Authorization: Bearer <pat>, Accept: application/vnd.github+json
 */
export function handleGithubIssues(req, res, url, state, { owner, repo, base }) {
  if (req.method !== 'GET') {
    return methodNotAllowed(res, 'GET');
  }

  const token = bearerToken(req);

  if (token === GITHUB_RATE_LIMIT_TOKEN) {
    return sendJson(
      res,
      429,
      { message: 'API rate limit exceeded' },
      { 'Retry-After': '1', 'X-RateLimit-Remaining': '0' }
    );
  }
  if (token === GITHUB_SCHEMA_ERROR_TOKEN) {
    return sendJson(res, 200, { oops: true });
  }
  if (token !== GITHUB_VALID_TOKEN) {
    return sendJson(res, 401, { message: 'Bad credentials' });
  }
  if (owner === 'missing' && repo === 'repo') {
    return sendJson(res, 404, { message: 'Not Found' });
  }

  const etag = `"mock-etag-${state.githubVersion + 1}"`;
  const ifNoneMatch = headerValue(req, 'if-none-match');
  if (etagMatches(ifNoneMatch, etag)) {
    return sendEmpty(res, 304, { ETag: etag });
  }

  const stateParam = url.searchParams.get('state') ?? 'open';
  if (!['open', 'closed', 'all'].includes(stateParam)) {
    return sendJson(res, 422, {
      message: 'Validation Failed',
      errors: [{ resource: 'Issue', field: 'state', code: 'invalid' }]
    });
  }

  const perPage = clamp(parseIntParam(url.searchParams.get('per_page'), 30), 1, 100);
  const page = Math.max(1, parseIntParam(url.searchParams.get('page'), 1));

  const sinceRaw = url.searchParams.get('since');
  let since = null;
  let sinceMs = null;
  if (sinceRaw !== null && sinceRaw !== '') {
    const parsed = Date.parse(sinceRaw);
    if (!Number.isFinite(parsed)) {
      return sendJson(res, 400, { message: 'Invalid since parameter' });
    }
    since = sinceRaw;
    sinceMs = parsed;
  }

  let issues = state.github.filter((issue) => stateParam === 'all' || issue.state === stateParam);
  if (sinceMs !== null) {
    issues = issues.filter((issue) => Date.parse(issue.updated_at) >= sinceMs);
  }

  const total = issues.length;
  const lastPage = Math.max(1, Math.ceil(total / perPage));
  const start = (page - 1) * perPage;
  const slice = issues.slice(start, start + perPage).map((issue) => toWireIssue(issue, owner, repo));

  const headers = { ETag: etag };
  const link = buildLinkHeader({
    base,
    owner,
    repo,
    state: stateParam,
    perPage,
    page,
    lastPage,
    since
  });
  if (link !== null) {
    headers.Link = link;
  }
  return sendJson(res, 200, slice, headers);
}
