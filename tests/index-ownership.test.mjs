import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { history, user, isIndex, textOf, deepFreeze } from './fixtures.mjs';
const coreUrl = process.env.TAAF_TEST_CORE ? pathToFileURL(process.env.TAAF_TEST_CORE)
  : new URL('../history-freeze-v2.mjs', import.meta.url);
const { prepareOutboundRequest: prepare, isFrozenBlock } = await import(coreUrl);
const fixture = (n = 70) => {
  const r = prepare({ input: history(n) });
  assert.equal(r.ok, true);
  return r.body;
};
const apply = (body, options) => {
  const r = prepare(body, options);
  assert.equal(r.ok, true, JSON.stringify(r.violations));
  return r.body;
};
const debugText = '[TAAF_INDEX]\nUser anchors:\nUSER_PASTED_DIAGNOSTIC\nCall observations:\ncustom log contents';

test('literal copy of a genuine index pasted as the latest user message survives', () => {
  const first = fixture();
  const pasted = user(textOf(first.input.find(isIndex)));
  const body = deepFreeze({ input: [...first.input, pasted] });
  const output = apply(body);
  assert.equal(output.input.at(-1), pasted);
  assert.equal(output.input.filter(isIndex).length, 2);
  assert.deepEqual(apply(output), output);
});

test('pasted index-shaped array message survives append and a second fold', () => {
  const first = fixture();
  const pasted = { role: 'user', type: 'message', content: [{ type: 'input_text', text: debugText }] };
  const output = apply({ input: [...first.input, pasted, ...history(50, 'next').slice(1)] });
  assert.ok(output.input.includes(pasted));
  assert.equal(output.input.filter(isIndex).length, 2);
  assert.deepEqual(output.input.at(-1), history(50, 'next').at(-1));
  assert.deepEqual(apply(output), output);
});

test('index-shaped user message between two frozen blocks stays at its native position', () => {
  const first = fixture(145);
  const pasted = user(debugText);
  const output = apply({ input: [...first.input.slice(0, 1), pasted, ...first.input.slice(1)] });
  assert.equal(output.input[1], pasted);
  assert.equal(output.input.filter(isIndex).length, 2);
  assert.deepEqual(output.input.filter(isFrozenBlock), first.input.filter(isFrozenBlock));
});

test('no recognized index in the generated position: do not relocate a tail user message', () => {
  const first = fixture();
  const index = first.input.find(isIndex);
  const body = { input: [...first.input.filter((i) => !isIndex(i)), structuredClone(index)] };
  const output = apply(body);
  assert.equal(output, body);
  assert.deepEqual(output.input.at(-1), index);
});

test('merely matching the marker in the index slot does not authorize deletion', () => {
  const first = fixture();
  const slot = first.input.findLastIndex(isFrozenBlock) + 1;
  const pasted = user(debugText);
  const body = { input: first.input.map((item, i) => i === slot ? pasted : item) };
  assert.equal(apply(body).input[slot], pasted);
});

test('index-like message with an image retains text and the attachment', () => {
  const first = fixture();
  const slot = first.input.findLastIndex(isFrozenBlock) + 1;
  const pasted = { role: 'user', content: [
    { type: 'input_text', text: textOf(first.input[slot]) },
    { type: 'input_image', file_id: 'keep_user_attachment' },
  ] };
  const body = { input: first.input.map((item, i) => i === slot ? pasted : item) };
  assert.equal(apply(body).input[slot], pasted);
});

test('a user message with its own id is retained even when slot and text match', () => {
  const first = fixture();
  const slot = first.input.findLastIndex(isFrozenBlock) + 1;
  const pasted = { ...structuredClone(first.input[slot]), id: 'msg_user_debug_log' };
  const body = { input: first.input.map((item, i) => i === slot ? pasted : item) };
  assert.equal(apply(body).input[slot], pasted);
});

test('only one generated index is replaced; adjacent identical user copy remains', () => {
  const first = fixture();
  const slot = first.input.findLastIndex(isFrozenBlock) + 1;
  const pasted = structuredClone(first.input[slot]);
  const output = apply({ input: [...first.input.slice(0, slot + 1), pasted, ...first.input.slice(slot + 1)] });
  assert.equal(output.input[slot + 1], pasted);
  assert.equal(output.input.filter(isIndex).length, 2);
});

test('marker text in an ordinary short unprocessed conversation is unchanged', () => {
  const body = { input: [user(debugText)] };
  assert.equal(apply(body), body);
});

test('a stale marker with changed policy is preserved rather than globally removed', () => {
  const first = fixture(105);
  const old = first.input.find(isIndex);
  const output = apply(first, { policy: { maxBlockTextBytes: 1024 } });
  assert.ok(output.input.includes(old));
});
