// curl transport for hosts whose Cloudflare front refuses Node's TLS client
// with a managed challenge while stock curl on the same egress is answered.
// Used only when a caller passes `viaCurl: true` to fetchJson (see _http.mjs).
// Stock curl, no impersonation: the caller's headers pass through unchanged and
// curl sends its own default User-Agent unless the caller sets one.
// Files prefixed with _ are never loaded as providers by scan.mjs.

import { execFile } from 'node:child_process';
import { isIP } from 'node:net';
import { isBlockedAddress, blockedAddressError } from './_ip-guard.mjs';
import { currentAbortSignal } from './_connection-scope.mjs';

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_STDOUT_BYTES = 32 * 1024 * 1024;
const MAX_ERROR_BODY_BYTES = 256 * 1024;

/**
 * Proxy URL for a curl request, honouring the same trust flag as the Node
 * transport. Undefined when no trusted egress proxy is configured: curl mode
 * is only used behind the proxy, which is what blocks private destinations.
 *
 * @param {string} url
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string | undefined}
 */
export function curlProxyFor(url, env = process.env) {
  if (env.CAREER_OPS_TRUST_PROXY_EGRESS !== '1') return undefined;
  const http = env.http_proxy || env.HTTP_PROXY || '';
  const https = env.https_proxy || env.HTTPS_PROXY || http;
  const proxy = new URL(url).protocol === 'https:' ? https : http;
  return proxy || undefined;
}

/**
 * Build the curl argument vector. Pure, so tests can assert it. Every value is
 * a separate argv entry: nothing passes through a shell. The body goes over
 * stdin (`--data-binary @-`), never argv.
 *
 * @param {string} url
 * @param {{ method?: string, headers?: Record<string,string>, hasBody?: boolean, proxy?: string, timeoutMs?: number }} [o]
 * @returns {string[]}
 */
export function buildCurlArgs(url, { method = 'GET', headers = {}, hasBody = false, proxy, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error(`curl transport: unsupported protocol ${parsed.protocol}`);
  const verb = String(method).toUpperCase();
  if (!/^[A-Z]+$/.test(verb)) throw new Error('curl transport: invalid method');
  const args = [
    '-q', '-sS', '-i', '--suppress-connect-headers', '--compressed',
    '--max-time', String(Math.max(1, Math.ceil(timeoutMs / 1000))),
    '--proto', '=https,http',
    '-X', verb,
  ];
  if (proxy) args.push('--proxy', proxy);
  for (const [name, value] of Object.entries(headers)) {
    if (!/^[A-Za-z0-9-]+$/.test(name) || /[\r\n]/.test(String(value))) throw new Error(`curl transport: invalid header ${JSON.stringify(name)}`);
    args.push('-H', `${name}: ${value}`);
  }
  if (hasBody) args.push('--data-binary', '@-');
  args.push('--url', parsed.href);
  return args;
}

/** Split `curl -i` output into status, headers, and body; skips 1xx blocks. */
export function parseCurlResponse(buf) {
  let rest = buf;
  for (;;) {
    const sep = rest.indexOf('\r\n\r\n');
    if (sep < 0) throw new Error('curl transport: malformed response (no header block)');
    const head = rest.subarray(0, sep).toString('latin1').split('\r\n');
    const body = rest.subarray(sep + 4);
    const m = /^HTTP\/\S+\s+(\d{3})(?:\s+(.*))?$/.exec(head[0]);
    if (!m) throw new Error('curl transport: malformed status line');
    const status = Number(m[1]);
    if (status >= 100 && status < 200) { rest = body; continue; }
    const headers = new Map();
    for (const line of head.slice(1)) {
      const i = line.indexOf(':');
      if (i > 0) headers.set(line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim());
    }
    return { status, statusText: m[2] ?? '', headers, body };
  }
}

/**
 * Run one request through the curl binary.
 *
 * @param {string} url
 * @param {{ method?: string, headers?: Record<string,string>, body?: string|Buffer|null, proxy?: string, timeoutMs?: number, signal?: AbortSignal|null, curlBin?: string }} [o]
 * @returns {Promise<{ status: number, statusText: string, headers: Map<string,string>, body: Buffer }>}
 */
export function fetchViaCurl(url, { method = 'GET', headers = {}, body = null, proxy, timeoutMs = DEFAULT_TIMEOUT_MS, signal = null, curlBin = 'curl' } = {}) {
  const hasBody = body !== null && body !== undefined;
  const args = buildCurlArgs(url, { method, headers, hasBody, proxy, timeoutMs });
  return new Promise((resolve, reject) => {
    const child = execFile(curlBin, args, {
      encoding: 'buffer', maxBuffer: MAX_STDOUT_BYTES, signal: signal ?? undefined,
      timeout: timeoutMs + 5_000, windowsHide: true,
    }, (err, stdout, stderr) => {
      if (err) {
        const detail = String(stderr || '').trim().slice(0, 300);
        const out = new Error(`curl transport failed: ${err.killed || err.code === 'ABORT_ERR' ? 'timeout or abort' : `exit ${err.code}`}${detail ? ` (${detail})` : ''}`);
        out.code = err.code;
        out.cause = err;
        return reject(out);
      }
      try { resolve(parseCurlResponse(stdout)); } catch (e) { reject(e); }
    });
    if (hasBody) child.stdin.on('error', () => {});
    child.stdin.end(hasBody ? body : undefined);
  });
}

/**
 * fetchJson-shaped wrapper: same error contract as providers/_http.mjs
 * (`status`, `body`, `retryAfter`, `cfMitigated`, `location` on a non-2xx), so
 * the retry ladder, Retry-After handling, and breaker work unchanged.
 *
 * @param {string} url
 * @param {import('./_types.js').FetchOptions & { curlBin?: string, env?: NodeJS.ProcessEnv }} [opts]
 * @returns {Promise<any|null>} Parsed JSON, or `undefined` when no trusted proxy is set (caller uses the Node transport).
 */
export async function fetchJsonViaCurl(url, opts = {}) {
  const env = opts.env ?? process.env;
  const proxy = curlProxyFor(url, env);
  if (!proxy) return undefined;
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && isBlockedAddress(host)) throw blockedAddressError(host, host);
  const headers = Object.fromEntries(new Headers(opts.headers || {}));
  const res = await fetchViaCurl(url, {
    method: opts.method ?? 'GET', headers, body: opts.body ?? null, proxy,
    timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, signal: currentAbortSignal(), curlBin: opts.curlBin,
  });
  opts.onResponse?.({ status: res.status, ok: res.status >= 200 && res.status < 300, headers: { get: (n) => res.headers.get(String(n).toLowerCase()) ?? null } });
  if (res.status < 200 || res.status >= 300) {
    const cf = res.headers.get('cf-mitigated') ?? null;
    const challenge = cf && /\bchallenge\b/i.test(cf) ? ` (Cloudflare challenge, cf-mitigated: ${cf})` : '';
    const err = new Error(`HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}${challenge}`);
    err.status = res.status;
    err.body = res.body.subarray(0, MAX_ERROR_BODY_BYTES).toString('utf8');
    err.retryAfter = res.headers.get('retry-after') ?? null;
    err.cfMitigated = cf;
    err.location = res.headers.get('location') ?? null;
    throw err;
  }
  return JSON.parse(res.body.toString('utf8').replace(/^﻿/, ''));
}

/**
 * fetch()-shaped wrapper for callers that read a Response themselves (status
 * checks, `res.json()`). curl follows no redirect, so `redirect: 'error'` is
 * kept by rejecting a 3xx, as fetch does.
 *
 * @param {string} url
 * @param {{ method?: string, headers?: Record<string,string>, body?: string|Buffer|null, timeoutMs?: number, signal?: AbortSignal|null, redirect?: string, curlBin?: string, env?: NodeJS.ProcessEnv }} [opts]
 * @returns {Promise<Response|undefined>} `undefined` when no trusted proxy is set (caller uses the Node transport).
 */
export async function fetchResponseViaCurl(url, opts = {}) {
  const proxy = curlProxyFor(url, opts.env ?? process.env);
  if (!proxy) return undefined;
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && isBlockedAddress(host)) throw blockedAddressError(host, host);
  const res = await fetchViaCurl(url, {
    method: opts.method ?? 'GET', headers: Object.fromEntries(new Headers(opts.headers || {})), body: opts.body ?? null, proxy,
    timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, signal: opts.signal ?? null, curlBin: opts.curlBin,
  });
  if (opts.redirect === 'error' && res.status >= 300 && res.status < 400) throw new TypeError(`curl transport: unexpected redirect (HTTP ${res.status})`);
  // curl --compressed already decoded the body; the stale length and encoding would mislead a reader.
  const headers = [...res.headers].filter(([name]) => name !== 'content-encoding' && name !== 'content-length');
  const noBody = res.status === 204 || res.status === 205 || res.status === 304;
  return new Response(noBody ? null : res.body, { status: res.status, headers });
}
