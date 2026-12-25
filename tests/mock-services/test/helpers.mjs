import { startMockServices } from '../src/index.js';

const active = [];

/** Starts a fresh mock-services instance and tracks it for cleanup. */
export async function startServices(options) {
  const service = await startMockServices(options);
  active.push(service);
  return service;
}

export async function stopAllServices() {
  while (active.length > 0) {
    await active.pop().close();
  }
}

/** fetch + JSON/text decoding helper. */
export async function request(url, { method = 'GET', headers = {}, body } = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    if (typeof body === 'string') {
      init.body = body;
    } else {
      init.body = JSON.stringify(body);
      if (!Object.keys(init.headers).some((key) => key.toLowerCase() === 'content-type')) {
        init.headers['Content-Type'] = 'application/json';
      }
    }
  }
  const response = await fetch(url, init);
  const text = await response.text();
  let json = null;
  if (text.length > 0) {
    json = JSON.parse(text);
  }
  return { status: response.status, headers: response.headers, text, body: json };
}

/** Parses a GitHub Link header into { rel: absoluteUrl }. */
export function parseLinkHeader(header) {
  if (!header) {
    return {};
  }
  const links = {};
  for (const part of header.split(',')) {
    const match = /^\s*<([^>]+)>;\s*rel="([^"]+)"\s*$/.exec(part);
    if (match) {
      links[match[2]] = match[1];
    }
  }
  return links;
}
