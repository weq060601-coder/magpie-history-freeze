import assert from 'node:assert/strict';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { history, user, call, result, isIndex, textOf, blockRows, unpack, deepFreeze } from './fixtures.mjs';
const coreUrl = process.env.TAAF_TEST_CORE ? pathToFileURL(process.env.TAAF_TEST_CORE) : new URL('../history-freeze-v2.mjs', import.meta.url);
const { prepareOutboundRequest: prepare, derivePolicy, isFrozenBlock, countModelTurns } = await import(coreUrl);
const folded = (input, options) => {
  const r = prepare({ input }, options);
  assert.equal(r.ok, true, JSON.stringify(r.violations));
  return r.body.input;
};

test('index is between last frozen block and intact native suffix', () => {
  const input = history(70);
  const output = folded(input);
  const lastBlock = output.findLastIndex(isFrozenBlock);
  assert.equal(output.findIndex(isIndex), lastBlock + 1);
  assert.deepEqual(output.at(-1), input.at(-1));
  assert.deepEqual(unpack(output), input);
  assert.deepEqual(output.slice(lastBlock + 2), input.slice(81));
});

test('repeat fold and append never embed or duplicate an old index', () => {
  const first = folded(history(70));
  assert.deepEqual(folded(first), first);
  const output = folded([...first, ...history(50, 'b').slice(1)]);
  assert.equal(output.filter(isIndex).length, 1);
  assert.ok(output.filter(isFrozenBlock).every((b) => !textOf(b).includes('[TAAF_INDEX]')));
  assert.deepEqual(output.filter(isFrozenBlock).slice(0, first.filter(isFrozenBlock).length), first.filter(isFrozenBlock));
  assert.deepEqual(unpack(output), [...history(70), ...history(50, 'b').slice(1)]);
  assert.deepEqual(folded(output), output);
  assert.ok(textOf(output.find(isIndex)).includes('FIRST_GOAL'));
});

test('index-shaped text outside the generated slot is preserved even below the soft trigger', () => {
  const first = folded(history(70));
  const index = first.find(isIndex);
  const misplaced = [...first.filter((i) => !isIndex(i)), index];
  const output = folded(misplaced);
  assert.deepEqual(output.at(-1), index);
  assert.deepEqual(output, misplaced);
});

test('protected earlier actions do not count toward the most recent native suffix', () => {
  const prefix = Array.from({ length: 40 }, (_, i) => [call(`early${i}`), result(`early${i}`),
    { role: 'developer', content: `barrier ${i}` }]).flat();
  const recent = history(40, 'recent');
  const output = folded([...prefix, ...recent]);
  assert.deepEqual(output.slice(-recent.length), recent);
});

test('aggressive retry uses multi-action windows', () => {
  assert.equal(derivePolicy({}, true).blockSize, 8);
  const output = folded(history(100), { aggressive: true });
  assert.ok(output.filter(isFrozenBlock).length <= 11);
  assert.ok(output.length < 60);
  assert.ok(countModelTurns(output) >= 15);
  assert.deepEqual(unpack(output), history(100));
});

test('standard item_reference keeps real target and reference native', () => {
  const target = { role: 'assistant', type: 'message', id: 'msg_0', content: 'target' };
  const ref = { type: 'item_reference', id: 'msg_0' };
  const input = [user('start'), target, ...history(45), ref, ...history(30, 'b')];
  const output = folded(input);
  assert.ok(output.includes(target));
  assert.ok(output.includes(ref));
  assert.deepEqual(unpack(output), input);
});

test('references crossing developer and tool output boundaries keep targets native', () => {
  const target = { ...call('target'), id: 'target_item' };
  const dev = { role: 'developer', content: 'do not move' };
  const ref = { type: 'item_reference', id: 'target_item' };
  const input = [target, result('target'), dev, ...history(40), ref, ...history(30, 'b')];
  const output = folded(input);
  assert.ok(output.includes(target) && output.includes(ref) && output.includes(dev));
  assert.deepEqual(unpack(output), input);
});

test('soft trigger plus pending tool is not a hard rejection', () => {
  const input = [...history(30), call('pending'), ...history(34, 'after')];
  const body = { input };
  assert.equal(countModelTurns(input), 65);
  const prepared = prepare(body);
  assert.equal(prepared.ok, true);
  assert.equal(prepared.body, body);
  assert.equal(prepared.changed, false);
});

test('pending tool which exceeds hard budget is blocked', () => {
  const r = prepare({ input: [user('start'), call('pending'), ...history(100)] });
  assert.equal(r.ok, false);
  assert.ok(r.violations.some((v) => v.includes('model_turns=')));
});

test('user-only fragment stays native; short tool segment waits for the enclosing window', () => {
  const u = user('before-dev');
  const d = { role: 'developer', content: 'priority' };
  let output = folded([u, d, ...history(70)]);
  assert.equal(output[0], u);
  assert.equal(output[1], d);
  const prefix = history(3, 'small');
  const short = [...prefix, d, ...history(20)];
  const unchanged = prepare({ input: short });
  assert.equal(unchanged.changed, false);
  assert.deepEqual(unchanged.body.input, short);
  output = folded([...prefix, d, ...history(70)]);
  assert.deepEqual(unpack(output), [...prefix, d, ...history(70)]);
  assert.deepEqual(blockRows(output[0]).map((row) => row.record), prefix);
  assert.equal(output[1], d);
  assert.deepEqual(output.slice(-50), history(70).slice(-50));
});

for (const field of ['output', 'content']) {
  test(`images in ${field} remain native and JSONL records keep newlines`, () => {
    const image = { type: 'input_image', file_id: 'file_test', detail: 'high' };
    const input = history(70).map((item) => item.type === 'function_call_output'
      ? { type: item.type, call_id: item.call_id, [field]: [{ type: 'input_text', text: 'image follows' }, image] }
      : item);
    const output = folded(input);
    let images = 0;
    for (const item of output) {
      if (isFrozenBlock(item)) {
        assert.ok(blockRows(item).length > 0);
        const parts = item.content;
        for (let i = 0; i < parts.length; i++) {
          if (parts[i].type === 'input_image') {
            images++;
            assert.deepEqual(parts[i], image);
            assert.ok(parts[i - 1].text.endsWith('\n'));
          }
        }
      } else if (item.type === 'function_call_output') {
        images += item[field].filter((p) => p.type === 'input_image').length;
      }
    }
    assert.equal(images, 70);
    assert.deepEqual(folded(output), output);
  });
}

test('separate id and call_id aliases do not incorrectly make every call a barrier', () => {
  const input = history(70).map((item) => item.type === 'function_call' ? { ...item, id: `item_${item.call_id}` } : item);
  const output = folded(input);
  assert.ok(output.some(isFrozenBlock));
  assert.deepEqual(unpack(output), input);
});

test('parallel out-of-order outputs and reasoning form an indivisible group', () => {
  const group = [{ type: 'reasoning', summary: [], encrypted_content: 'opaque' }, call('p1'), call('p2'), result('p2'), result('p1')];
  const input = [user('start'), ...group, ...history(70)];
  const output = folded(input);
  const records = output.filter(isFrozenBlock).flatMap(blockRows).map((r) => r.record);
  assert.equal(records.filter((r) => r.call_id?.startsWith('p')).length, 4);
  assert.ok(!JSON.stringify(records).includes('encrypted_content'));
});

test('duplicate call ids and reversed result/call order are retained as local native barriers', () => {
  const group = [call('dup'), call('dup'), result('dup')];
  const input = [user('start'), ...group, ...history(70)];
  const output = folded(input);
  assert.ok(group.every((item) => output.includes(item)));
  assert.deepEqual(unpack(output), input);
  const reverse = [result('reverse'), call('reverse')];
  const out2 = folded([...reverse, ...history(70)]);
  assert.ok(reverse.every((item) => out2.includes(item)));
});

test('input is immutable and disabled/compact/incremental bypass all budgets', () => {
  const body = deepFreeze({ input: history(100), max_output_tokens: 4096, tools: [{ name: 't' }] });
  const before = JSON.stringify(body);
  assert.equal(prepare(body).ok, true);
  assert.equal(JSON.stringify(body), before);
  for (const option of ['disabled', 'compact', 'incremental'])
    assert.equal(prepare(body, { [option]: true, policy: { hardBodyBytes: 1 } }).body, body);
});

test('small limit derivation remains feasible', () => {
  for (const L of [6, 10, 20, 50, 100]) {
    for (const aggressive of [false, true]) {
      const p = derivePolicy({ measuredLimit: L }, aggressive);
      assert.ok(p.blockSize >= 1 && p.keepMin >= 1);
      assert.ok(p.blockSize + p.keepMin - 1 <= p.safePeak && p.safePeak <= p.hardPeak && p.hardPeak < L);
    }
  }
});

test('45 KB atomic output is preserved or diagnosed by the configured message hard limit', () => {
  const input = [user('start'), call('big'), result('big', 'x'.repeat(45 * 1024)), ...history(70)];
  const output = folded(input);
  assert.deepEqual(unpack(output), input);
  const r = prepare({ input }, { policy: { hardSingleMsgBytes: 32 * 1024 } });
  assert.equal(r.ok, false);
  assert.ok(r.violations.some((v) => v.startsWith('max_single_msg_bytes=')));
});

test('anchor bounds preserve first and newest user entries; omission marker denotes the gap', () => {
  const input = Array.from({ length: 180 }, (_, i) => [user(`USER_${i}_` + '文'.repeat(500)), call(`c${i}`), result(`c${i}`)]).flat();
  const output = folded(input);
  const anchor = textOf(output.find(isIndex));
  assert.ok(Buffer.byteLength(anchor) <= 12288);
  assert.ok(anchor.includes('USER_0_'));
  const users = output.filter(isFrozenBlock).flatMap(blockRows).map((r) => r.record).filter((r) => r.role === 'user');
  const newest = users.at(-1).content.split('_').slice(0, 2).join('_') + '_';
  assert.ok(anchor.includes(newest));
  assert.ok(anchor.indexOf('omitted middle') > anchor.indexOf('USER_0_'));
  assert.ok(anchor.indexOf('omitted middle') < anchor.indexOf(newest));
});

test('remove redundant index first when total items are tight', () => {
  const input = history(70);
  const withAnchor = prepare({ input });
  const r = prepare({ input }, { policy: { hardTotalItems: withAnchor.body.input.length - 1 } });
  assert.equal(r.ok, true);
  assert.equal(r.anchorIncluded, false);
  assert.deepEqual(unpack(r.body.input), input);
});

test('token estimate includes tools/instructions and output reserve', () => {
  const r = prepare({ input: [user('short')], instructions: 'x'.repeat(3000), tools: [{ description: 'x'.repeat(3000) }], max_output_tokens: 2000 },
    { policy: { hardTokenLimit: 4000 } });
  assert.equal(r.ok, false);
  assert.ok(r.violations.some((v) => v.includes('output_reserve(2000)')));
});

test('append-only inputs retain old frozen block bytes across multiple windows', () => {
  let previous = [];
  for (const n of [65, 70, 80, 90, 105, 120, 145, 160, 190]) {
    const input = history(n);
    const output = folded(input);
    const blocks = output.filter(isFrozenBlock).map((b) => JSON.stringify(b));
    assert.deepEqual(blocks.slice(0, previous.length), previous);
    assert.deepEqual(unpack(output), input);
    previous = blocks;
  }
});

test('large unbroken window does not repeatedly serialize the entire growing bucket', () => {
  let reads = 0;
  const input = history(400);
  for (const item of input) Object.defineProperty(item, 'probe', { enumerable: true, get() { reads++; return 'value'; } });
  const r = prepare({ input }, { policy: { measuredLimit: 500, maxBlockTextBytes: 10000000 } });
  assert.equal(r.ok, true);
  assert.ok(reads < input.length * 100, `serialization read count ${reads}`);
});
