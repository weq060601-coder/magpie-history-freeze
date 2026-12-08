import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { history, user, call } from './fixtures.mjs';
import { countModelTurns } from '../history-freeze-v2.mjs';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const answer = (res, status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
async function setup(t, handler, extraEnv = {}) {
  const requests = [];
  const upstream = createServer(async (req, res) => {
    try {
      const parts = [];
      for await (const chunk of req) parts.push(chunk);
      const raw = Buffer.concat(parts);
      let body;
      try { body = JSON.parse(raw); } catch { body = null; }
      requests.push({ path: req.url, headers: req.headers, raw, body });
      await handler(req, res, requests.at(-1), requests.length);
    } catch (error) { res.destroy(error); }
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('TAAF_')));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../proxy.mjs', import.meta.url))], {
    env: { ...env, TAAF_HOST: '127.0.0.1', TAAF_PORT: '0',
      TAAF_UPSTREAM_BASE_URL: `http://127.0.0.1:${upstream.address().port}`, ...extraEnv },
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (chunk) => { log += chunk; });
  child.stderr.on('data', (chunk) => { log += chunk; });
  t.after(async () => {
    if (child.exitCode === null) { const done = once(child, 'exit'); child.kill(); await done; }
    upstream.closeAllConnections();
    await new Promise((resolve) => upstream.close(resolve));
  });
  for (let i = 0; i < 100 && !log.includes('TAAF proxy listening'); i++) {
    if (child.exitCode !== null) throw new Error(log);
    await delay(25);
  }
  const base = log.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
  assert.ok(base, log);
  const send = (body, path = '/v1/responses', headers = {}) => fetch(`${base}${path}`, {
    method: 'POST', body: Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...headers }, signal: AbortSignal.timeout(5000),
  });
  return { base, requests, send, log: () => log, child };
}

test('gzip request folds, clears content-encoding and emits no secrets or dialogue in logs', async (t) => {
  const f = await setup(t, (_req, res) => answer(res, 200, { status: 'completed' }));
  const input = history(70);
  input[0] = user('PRIVATE_DIALOGUE_DO_NOT_LOG');
  const response = await f.send(gzipSync(JSON.stringify({ input })), '/v1/responses', {
    'content-encoding': 'gzip', authorization: 'Bearer PRIVATE_TEST_KEY',
  });
  assert.equal(response.status, 200); await response.text();
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].headers['content-encoding'], undefined);
  assert.equal(f.requests[0].headers.authorization, 'Bearer PRIVATE_TEST_KEY');
  assert.equal(countModelTurns(f.requests[0].body.input), 30);
  await delay(20);
  assert.match(f.log(), /event=prepared changed=true/);
  assert.doesNotMatch(f.log(), /PRIVATE_DIALOGUE_DO_NOT_LOG|PRIVATE_TEST_KEY/);
});

test('gzip cannot bypass configured hard body gate', async (t) => {
  const f = await setup(t, (_req, res) => answer(res, 200, {}), { TAAF_HARD_BODY_BYTES: '100' });
  const response = await f.send(gzipSync(JSON.stringify({ input: [user('x'.repeat(500))] })), '/v1/responses', { 'content-encoding': 'gzip' });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.type, 'taaf_budget_exceeded');
  assert.equal(f.requests.length, 0);
});

test('decoded body size is limited even for a tiny compressed request', async (t) => {
  const f = await setup(t, (_req, res) => answer(res, 200, {}), { TAAF_MAX_REQUEST_BYTES: '1000' });
  const response = await f.send(gzipSync(JSON.stringify({ input: [user('x'.repeat(10000))] })), '/v1/responses', { 'content-encoding': 'gzip' });
  assert.equal(response.status, 413); await response.text();
  assert.equal(f.requests.length, 0);
});

test('input_tokens and compact subpaths pass through unchanged', async (t) => {
  const f = await setup(t, (_req, res) => answer(res, 200, {}));
  const bytes = Buffer.from(JSON.stringify({ input: history(100) }));
  for (const path of ['/v1/responses/input_tokens', '/v1/responses/compact']) {
    const response = await f.send(bytes, path); assert.equal(response.status, 200); await response.text();
    assert.deepEqual(f.requests.at(-1).raw, bytes);
    assert.equal(f.requests.at(-1).path, path);
  }
});

test('malformed JSON, bad gzip and unsupported encodings fail visibly rather than bypass', async (t) => {
  const f = await setup(t, (_req, res) => answer(res, 200, {}));
  for (const [bytes, headers, expected] of [
    ['{broken', {}, 400], ['bad gzip', { 'content-encoding': 'gzip' }, 400],
    ['{}', { 'content-encoding': 'unknown-fixture' }, 415],
  ]) {
    const response = await f.send(bytes, '/v1/responses', headers);
    assert.equal(response.status, expected); await response.text();
  }
  assert.equal(f.requests.length, 0);
});

test('legal pending 65-turn request reaches upstream byte-for-byte', async (t) => {
  const f = await setup(t, (_req, res) => answer(res, 200, {}));
  const raw = JSON.stringify({ input: [...history(30), call('pending'), ...history(34, 'b')] }, null, 2);
  const response = await f.send(raw); assert.equal(response.status, 200); await response.text();
  assert.equal(f.requests[0].raw.toString(), raw);
});

test('exact turn-limit 400 retries once from original history with fewer native turns', async (t) => {
  const f = await setup(t, (_req, res, _body, n) => n === 1
    ? answer(res, 400, { error: { code: 'session_turn_limit_exceeded' } })
    : answer(res, 200, { status: 'completed' }));
  const response = await f.send({ input: history(100) });
  assert.equal(response.status, 200); await response.text();
  assert.equal(f.requests.length, 2);
  assert.ok(countModelTurns(f.requests[1].body.input) < countModelTurns(f.requests[0].body.input));
  assert.ok(f.requests[1].body.input.length < 60);
  assert.match(f.log(), /event=retry /);
});

test('second turn-limit 400 is forwarded without third attempt', async (t) => {
  const f = await setup(t, (_req, res) => answer(res, 400, { error: { code: 'session_turn_limit_exceeded' } }));
  const response = await f.send({ input: history(100) });
  assert.equal(response.status, 400); await response.text();
  assert.equal(f.requests.length, 2);
});

test('different JSON with unchanged primary metric is not retried', async (t) => {
  const f = await setup(t, (_req, res) => answer(res, 400, { error: { code: 'session_turn_limit_exceeded' } }));
  // Both policies freeze the first 40 turns. The pending call locks the remaining
  // 25 turns. Smaller retry blocks change the JSON but not the primary metric.
  const input = [...history(40), call('pending'), ...history(24, 'locked')];
  const response = await f.send({ input });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, 'session_turn_limit_exceeded');
  assert.equal(f.requests.length, 1);
  assert.match(f.log(), /reason=no_primary_reduction metric=model_turns before=25 after=25/);
});

test('503 and max_messages are forwarded without retry', async (t) => {
  let status = 503;
  const f = await setup(t, (_req, res) => answer(res, status, { error: { code: status === 503 ? 'api_error' : 'max_messages' } }));
  for (const code of [503, 400]) {
    status = code;
    const before = f.requests.length;
    const response = await f.send({ input: history(100) });
    assert.equal(response.status, code); await response.text();
    assert.equal(f.requests.length - before, 1);
  }
});

test('SSE bytes stream through; a later disconnect never retries and proxy stays alive', async (t) => {
  const first = 'event: response.output_text.delta\ndata: {"delta":"first"}\n\n';
  const f = await setup(t, async (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(first);
    await delay(80);
    res.destroy();
  });
  const response = await f.send({ input: history(70), stream: true });
  const reader = response.body.getReader();
  assert.equal(Buffer.from((await reader.read()).value).toString(), first);
  await assert.rejects(async () => { while (!(await reader.read()).done) {} });
  await delay(30);
  assert.equal(f.requests.length, 1);
  const health = await fetch(`${f.base}/__taaf/health`);
  assert.equal(health.status, 200); await health.text();
});

test('upstream disconnect before response returns 502 and keeps proxy alive', async (t) => {
  const f = await setup(t, (_req, res) => { res.destroy(); });
  const response = await f.send({ input: history(70) });
  assert.equal(response.status, 502); await response.text();
  assert.equal(f.requests.length, 1);
  const health = await fetch(`${f.base}/__taaf/health`);
  assert.equal(health.status, 200); await health.text();
});

test('SSE completion usage including cached tokens is forwarded unchanged', async (t) => {
  const event = { type: 'response.completed', response: { status: 'completed', usage: {
    input_tokens: 1000, input_tokens_details: { cached_tokens: 750 }, output_tokens: 20, total_tokens: 1020,
  } } };
  const wire = `event: response.completed\ndata: ${JSON.stringify(event)}\n\n`;
  const f = await setup(t, (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(wire);
  });
  const response = await f.send({ input: [user('short')], stream: true });
  assert.equal(response.status, 200);
  const forwarded = await response.text();
  assert.equal(forwarded, wire);
  const payload = forwarded.split('\n').find((line) => line.startsWith('data: ')).slice(6);
  assert.equal(JSON.parse(payload).response.usage.input_tokens_details.cached_tokens, 750);
  assert.equal(f.requests.length, 1);
});
