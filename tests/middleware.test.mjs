import test from 'node:test';
import assert from 'node:assert/strict';
import { onProvider } from '../middleware.mjs';
import { history, deepFreeze } from './fixtures.mjs';
const body = deepFreeze({ model: 'fixture', input: history(70), stream: true });
const ctx = { protocol: 'responses', provider: { id: 'a' }, path: '/v1/responses', options: { providers: ['a'] } };

test('only selected provider changes and failover starts from unmodified history', () => {
  const a = onProvider(body, ctx);
  assert.ok(a && a !== body);
  assert.equal(a.model, body.model);
  assert.equal(a.stream, body.stream);
  assert.equal(body.input.length, 141);
  assert.equal(onProvider(body, { ...ctx, provider: { id: 'b' } }), undefined);
  assert.equal(onProvider(body, { ...ctx, protocol: 'chat' }), undefined);
  assert.equal(onProvider(body, { ...ctx, options: {} }), undefined);
});

test('disabled supplier bypasses even impossible configured budgets', () => {
  assert.equal(onProvider(body, { ...ctx, options: { providers: [], policy: { measuredLimit: 1, hardBodyBytes: 1 } } }), undefined);
});

test('middleware input_tokens and compact subroutes are not generation', () => {
  for (const path of ['/v1/responses/input_tokens', '/v1/responses/compact', '/v1/responses/compact/'])
    assert.equal(onProvider(body, { ...ctx, path }), undefined);
  assert.equal(onProvider({ ...body, input: [...body.input, { type: 'compaction_trigger' }] }, ctx), undefined);
});

test('middleware leaves incremental and server-state requests unchanged', () => {
  for (const fields of [{ previous_response_id: 'r' }, { conversation: 'c' }, { generate: false }])
    assert.equal(onProvider({ ...body, ...fields }, ctx), undefined);
});
