import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';
import { prepareOutboundRequest, derivePolicy } from './history-freeze-v2.mjs';

const PORT = process.env.TAAF_PORT === '0' ? 0 : positiveInteger(process.env.TAAF_PORT, 8789);
const HOST = process.env.TAAF_HOST || '127.0.0.1';
const UPSTREAM_BASE_URL = process.env.TAAF_UPSTREAM_BASE_URL || 'https://api.xingchiapi.com';
const MAX_REQUEST_BYTES = positiveInteger(process.env.TAAF_MAX_REQUEST_BYTES, 128 * 1024 * 1024);
const POLICY = {
  measuredLimit: positiveInteger(process.env.TAAF_MEASURED_LIMIT, 100),
  primaryMetric: process.env.TAAF_PRIMARY_METRIC || 'model_turns',
  maxBlockTextBytes: positiveInteger(process.env.TAAF_BLOCK_TEXT_BYTES, 24 * 1024),
  hardTotalItems: optionalInteger(process.env.TAAF_HARD_TOTAL_ITEMS),
  hardSingleMsgBytes: optionalInteger(process.env.TAAF_HARD_SINGLE_MSG_BYTES),
  hardBodyBytes: optionalInteger(process.env.TAAF_HARD_BODY_BYTES),
  hardTokenLimit: optionalInteger(process.env.TAAF_HARD_TOKEN_LIMIT),
  outputTokenReserve: positiveInteger(process.env.TAAF_OUTPUT_TOKEN_RESERVE, 0),
};
if (POLICY.measuredLimit < 6) throw new RangeError('TAAF_MEASURED_LIMIT must be at least 6.');
const PRIMARY_METRIC = derivePolicy(POLICY).primaryMetric;

function positiveInteger(value, fallback) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
}

function optionalInteger(value) {
  if (value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function json(response, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
  });
  response.end(body);
}

async function readRequest(request) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > MAX_REQUEST_BYTES) throw Object.assign(new Error('request body exceeds local proxy limit'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function decodeRequestBody(request, rawBytes) {
  const encoding = String(request.headers['content-encoding'] ?? 'identity').trim().toLowerCase();
  if (!encoding || encoding === 'identity') return rawBytes;
  try {
    const limits = { maxOutputLength: MAX_REQUEST_BYTES };
    if (encoding === 'gzip' || encoding === 'x-gzip') return gunzipSync(rawBytes, limits);
    if (encoding === 'deflate') return inflateSync(rawBytes, limits);
    if (encoding === 'br') return brotliDecompressSync(rawBytes, limits);
  } catch (error) {
    throw Object.assign(new Error('Could not decode compressed Responses request.'), {
      status: error?.code === 'ERR_BUFFER_TOO_LARGE' ? 413 : 400,
    });
  }
  throw Object.assign(new Error(`Unsupported request Content-Encoding: ${encoding}`), { status: 415 });
}

function upstreamUrl(requestUrl) {
  const base = new URL(UPSTREAM_BASE_URL);
  const incoming = new URL(requestUrl, 'http://127.0.0.1');
  const basePath = base.pathname.replace(/\/$/, '');
  let path = incoming.pathname;
  if (basePath && path.startsWith(`${basePath}/`)) path = path.slice(basePath.length);
  else if (basePath && path === basePath) path = '/';
  if (!basePath && /^\/responses(?:\/|$)/.test(path)) path = `/v1${path}`;
  base.pathname = `${basePath}${path}` || '/';
  base.search = incoming.search;
  return base;
}

function requestHeaders(source) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined || value === null || ['host', 'content-length', 'connection', 'transfer-encoding'].includes(name.toLowerCase())) continue;
    if (Array.isArray(value)) headers.set(name, value.join(', '));
    else headers.set(name, String(value));
  }
  return headers;
}

function responseHeaders(source) {
  const headers = {};
  for (const [name, value] of source.entries()) {
    if (['connection', 'content-length', 'content-encoding', 'transfer-encoding', 'keep-alive'].includes(name.toLowerCase())) continue;
    headers[name] = value;
  }
  return headers;
}

async function callUpstream(request, bodyBytes, jsonBody = null) {
  const target = upstreamUrl(request.url);
  const headers = requestHeaders(request.headers);
  let body = bodyBytes.length ? bodyBytes : undefined;
  if (jsonBody) {
    body = Buffer.from(JSON.stringify(jsonBody));
    headers.set('content-type', 'application/json');
    headers.delete('content-encoding');
  }
  return fetch(target, {
    method: request.method,
    headers,
    body: ['GET', 'HEAD'].includes(request.method) ? undefined : body,
    signal: AbortSignal.timeout(10 * 60 * 1000),
  });
}

async function relay(response, upstream) {
  const headers = responseHeaders(upstream.headers);
  response.writeHead(upstream.status, headers);
  if (!upstream.body) {
    response.end();
    return;
  }
  await pipeline(Readable.fromWeb(upstream.body), response);
}

async function relayBuffered(response, upstream, body) {
  const headers = responseHeaders(upstream.headers);
  headers['content-length'] = String(body.length);
  response.writeHead(upstream.status, headers);
  response.end(body);
}

function isResponsesRequest(request) {
  return request.method === 'POST' && /\/responses\/?$/.test(new URL(request.url, 'http://localhost').pathname);
}

function isCompactRequest(request, body) {
  const path = new URL(request.url, 'http://localhost').pathname;
  return /\/responses\/compact\/?$/.test(path)
    || (Array.isArray(body?.input) && body.input.some((item) => item?.type === 'compaction_trigger'));
}

function isTurnLimitError(status, body) {
  if (status !== 400) return false;
  const text = body.toString('utf8');
  try {
    const value = JSON.parse(text);
    const markers = [value?.error?.type, value?.error?.code, value?.code, value?.type];
    return markers.some((marker) => marker === 'session_turn_limit_exceeded');
  } catch {
    return text.includes('session_turn_limit_exceeded');
  }
}

function logEvent(requestId, event, details = {}) {
  const fields = Object.entries(details).map(([key, value]) => `${key}=${String(value)}`).join(' ');
  console.log(`[taaf] id=${requestId} event=${event}${fields ? ` ${fields}` : ''}`);
}

async function respondWithUpstream(request, response, rawBytes, originalBody, preparedBody, requestId, changed, preparedMetrics) {
  const first = await callUpstream(request, rawBytes, changed ? preparedBody : null);
  if (first.status !== 400) {
    logEvent(requestId, 'upstream', { status: first.status, retried: false });
    return relay(response, first);
  }

  // Buffer only the small error response. It is never sent to the caller before the retry decision.
  const errorBody = Buffer.from(await first.arrayBuffer());
  if (!isTurnLimitError(first.status, errorBody) || !originalBody) {
    logEvent(requestId, 'upstream', { status: first.status, retried: false });
    return relayBuffered(response, first, errorBody);
  }

  const retry = prepareOutboundRequest(originalBody, { policy: POLICY, aggressive: true });
  if (!retry.ok || !retry.changed || JSON.stringify(retry.body) === JSON.stringify(preparedBody)) {
    logEvent(requestId, 'retry_skipped', { reason: retry.ok ? 'no_further_fold' : 'hard_budget', status: 400 });
    return relayBuffered(response, first, errorBody);
  }
  const before = preparedMetrics?.[PRIMARY_METRIC];
  const after = retry.metrics?.[PRIMARY_METRIC];
  if (!Number.isFinite(before) || !Number.isFinite(after) || after >= before) {
    logEvent(requestId, 'retry_skipped', { reason: 'no_primary_reduction', metric: PRIMARY_METRIC, before, after, status: 400 });
    return relayBuffered(response, first, errorBody);
  }

  logEvent(requestId, 'retry', { reason: 'session_turn_limit_exceeded', metric: PRIMARY_METRIC, before, after, items_out: retry.body.input?.length ?? 0 });
  const second = await callUpstream(request, rawBytes, retry.body);
  if (second.status === 400) {
    const secondBody = Buffer.from(await second.arrayBuffer());
    logEvent(requestId, 'upstream', { status: second.status, retried: true });
    return relayBuffered(response, second, secondBody);
  }
  logEvent(requestId, 'upstream', { status: second.status, retried: true });
  return relay(response, second);
}

const server = createServer(async (request, response) => {
  if (request.method === 'GET' && request.url === '/__taaf/health') {
    return json(response, 200, { ok: true, version: '2.0.3', upstream: new URL(UPSTREAM_BASE_URL).host });
  }
  let rawBytes;
  const requestId = randomUUID().slice(0, 8);
  try {
    rawBytes = await readRequest(request);
    if (!isResponsesRequest(request)) return await relay(response, await callUpstream(request, rawBytes));
    const decodedBytes = decodeRequestBody(request, rawBytes);
    let bodyObject;
    try { bodyObject = JSON.parse(decodedBytes.toString('utf8')); }
    catch {
      logEvent(requestId, 'invalid_json', { status: 400 });
      return json(response, 400, { error: { type: 'taaf_invalid_json', message: 'Responses request body is not valid JSON.' } });
    }

    if (isCompactRequest(request, bodyObject)) {
      logEvent(requestId, 'bypass', { reason: 'native_compact' });
      return await relay(response, await callUpstream(request, rawBytes));
    }
    const prepared = prepareOutboundRequest(bodyObject, { policy: POLICY });
    if (!prepared.ok) {
      logEvent(requestId, 'budget_reject', { items_in: bodyObject.input?.length ?? 0, violations: prepared.violations.length });
      return json(response, 400, {
        error: {
          type: 'taaf_budget_exceeded',
          message: 'Request exceeds configured outbound limits after safe history folding.',
          violations: prepared.violations,
          metrics: prepared.metrics ?? null,
        },
      });
    }
    logEvent(requestId, 'prepared', {
      changed: prepared.changed,
      items_in: bodyObject.input?.length ?? 0,
      items_out: prepared.body?.input?.length ?? 0,
      anchor: prepared.anchorIncluded ?? false,
    });
    return await respondWithUpstream(request, response, rawBytes, bodyObject, prepared.body, requestId, prepared.changed, prepared.metrics);
  } catch (error) {
    logEvent(requestId, 'proxy_error', { status: Number.isInteger(error?.status) ? error.status : 502, name: error?.name ?? 'Error' });
    if (response.headersSent) {
      response.destroy(error);
      return;
    }
    const status = Number.isInteger(error?.status) ? error.status : 502;
    return json(response, status, { error: { type: 'taaf_proxy_error', message: error.message || 'Proxy request failed.' } });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`TAAF proxy listening on http://${HOST}:${server.address().port}; upstream host=${new URL(UPSTREAM_BASE_URL).host}`);
  console.log(`policy metric=${POLICY.primaryMetric} limit=${POLICY.measuredLimit} hard_items=${POLICY.hardTotalItems ?? 'unset'}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}

