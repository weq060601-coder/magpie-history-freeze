import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { history, call, result, user, unpack, textOf, isIndex, blockRows } from './fixtures.mjs';
const coreUrl = process.env.TAAF_TEST_CORE ? pathToFileURL(process.env.TAAF_TEST_CORE) : new URL('../history-freeze-v2.mjs', import.meta.url);
const { prepareOutboundRequest: prepare, countModelTurns, isFrozenBlock } = await import(coreUrl);

function periodic(count, kind, every) {
  const input = [user('first requirement')];
  for (let i = 0; i < count; i++) {
    if (i && i % every === 0) input.push(kind === 'developer'
      ? { role: 'developer', content: `reminder ${i}` }
      : { role: 'user', content: [{ type: 'input_image', file_id: `screenshot_${i}`, detail: 'high' }] });
    input.push(call(`t${i}`), result(`t${i}`));
  }
  return input;
}

for (const [kind, every] of [['developer', 10], ['image', 3]]) {
  test(`${kind} every ${every} turns: 105 turns fold; barriers, order and native suffix survive`, () => {
    const input = periodic(105, kind, every);
    const r = prepare({ input });
    assert.equal(r.ok, true, JSON.stringify(r.violations));
    assert.ok(r.body.input.some(isFrozenBlock));
    assert.equal(countModelTurns(r.body.input), 25);
    assert.deepEqual(unpack(r.body.input), input);
    const barriers = input.filter((i) => i.role === 'developer' || Array.isArray(i.content));
    assert.ok(barriers.every((b) => r.body.input.includes(b)));
    const nativeStart = r.body.input.findIndex((i) => i.call_id === 't80');
    assert.deepEqual(r.body.input.slice(nativeStart), input.slice(input.findIndex((i) => i.call_id === 't80')));
    assert.deepEqual(prepare(r.body).body, r.body);
  });

  test(`${kind} append across windows keeps sealed prefixes stable`, () => {
    let previous = [];
    for (const count of [65, 79, 80, 91, 105, 130, 145, 185]) {
      const r = prepare({ input: periodic(count, kind, every) });
      assert.equal(r.ok, true, JSON.stringify(r.violations));
      const blocks = r.body.input.filter(isFrozenBlock).map((b) => JSON.stringify(b));
      assert.deepEqual(blocks.slice(0, previous.length), previous);
      assert.deepEqual(unpack(r.body.input), periodic(count, kind, every));
      previous = blocks;
    }
  });

  test(`${kind} already-folded input appends without losing its first goal or duplicating indexes`, () => {
    const original = periodic(105, kind, every);
    const first = prepare({ input: original });
    assert.equal(first.ok, true);
    const full = periodic(155, kind, every);
    const r = prepare({ input: [...first.body.input, ...full.slice(original.length)] });
    assert.equal(r.ok, true, JSON.stringify(r.violations));
    assert.deepEqual(unpack(r.body.input), full);
    assert.equal(r.body.input.filter(isIndex).length, 1);
    assert.ok(textOf(r.body.input.find(isIndex)).includes('first requirement'));
    assert.deepEqual(r.body.input.filter(isFrozenBlock).slice(0, first.body.input.filter(isFrozenBlock).length), first.body.input.filter(isFrozenBlock));
    assert.deepEqual(prepare(r.body).body, r.body);
  });
}

test('frequent barriers still obey a separate configured hard item limit', () => {
  const r = prepare({ input: periodic(105, 'image', 3) }, { policy: { hardTotalItems: 20 } });
  assert.equal(r.ok, false);
  assert.ok(r.violations.some((v) => v.startsWith('total_items=')));
});

test('image during pending parallel calls never splits the atomic group', () => {
  const image = { role: 'user', content: [{ type: 'input_image', file_id: 'pending_image' }] };
  const group = [call('a'), image, call('b'), result('a'), result('b')];
  const input = [user('start'), ...group, ...history(105)];
  const r = prepare({ input });
  assert.equal(r.ok, true);
  assert.ok(group.every((item) => r.body.input.includes(item)));
  assert.deepEqual(unpack(r.body.input), input);
});

for (const longText of ['汉'.repeat(1200), '😀汉'.repeat(600)]) {
  test(`UTF-8 first requirement retains both anchor and call ledger (${Buffer.byteLength(longText)} bytes)`, () => {
    const input = [user(longText), ...history(105).slice(1)];
    const r = prepare({ input }, { policy: { maxBlockTextBytes: 8192 } });
    assert.equal(r.ok, true, JSON.stringify(r.violations));
    assert.equal(r.anchorIncluded, true);
    const text = textOf(r.body.input.find(isIndex));
    assert.ok(Buffer.byteLength(text) <= 4096);
    assert.ok(text.includes('block#1:seq#1 user:'));
    assert.ok(text.includes('output_observed'));
    assert.ok(text.isWellFormed());
    assert.deepEqual(unpack(r.body.input), input);
  });
}

test('long first and latest corrections share the UTF-8 anchor quota', () => {
  const input = Array.from({ length: 105 }, (_, i) => [user(`ENTRY_${i}:` + '汉'.repeat(1200)), call(`c${i}`), result(`c${i}`)]).flat();
  const r = prepare({ input }, { policy: { maxBlockTextBytes: 8192 } });
  assert.equal(r.ok, true);
  const anchor = textOf(r.body.input.find(isIndex));
  assert.ok(anchor.includes('ENTRY_0:'));
  const latest = r.body.input.filter(isFrozenBlock).flatMap(blockRows).map((r) => r.record).filter((i) => i.role === 'user').at(-1);
  assert.ok(anchor.includes(latest.content.split(':')[0] + ':'));
  assert.ok(anchor.includes('output_observed'));
  assert.ok(Buffer.byteLength(anchor) <= 4096);
  assert.deepEqual(unpack(r.body.input), input);
});

test('tiny text budgets still bound each UTF-8 index section without malformed surrogate pairs', () => {
  const input = [user('😀中文'.repeat(600)), ...history(105).slice(1)];
  for (const maxBlockTextBytes of [128, 256, 512, 1024, 2048]) {
    const r = prepare({ input }, { policy: { maxBlockTextBytes } });
    assert.equal(r.ok, true, JSON.stringify(r.violations));
    assert.equal(r.anchorIncluded, true);
    const text = textOf(r.body.input.find(isIndex));
    assert.ok(Buffer.byteLength(text) <= maxBlockTextBytes / 2);
    assert.ok(text.isWellFormed());
    assert.deepEqual(unpack(r.body.input), input);
  }
});

test('block numbers and exact hard wire sizes stay correct across 9/10', () => {
  const input = periodic(145, 'image', 3);
  const r = prepare({ input });
  assert.equal(r.ok, true);
  const blocks = r.body.input.filter(isFrozenBlock);
  assert.ok(blocks.length > 10);
  assert.deepEqual(blocks.map((b) => blockRows(b)[0].block), blocks.map((_, i) => i + 1));
  const hardBytes = Math.max(...blocks.map((b) => Buffer.byteLength(JSON.stringify(b))),
    ...input.map((i) => Buffer.byteLength(JSON.stringify(i))));
  const constrained = prepare({ input }, { policy: { hardSingleMsgBytes: hardBytes } });
  assert.equal(constrained.ok, true, JSON.stringify(constrained.violations));
  assert.deepEqual(constrained.body.input.filter(isFrozenBlock), blocks);
  assert.deepEqual(unpack(constrained.body.input), input);
});
