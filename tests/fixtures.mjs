export const user = (text) => ({ role: 'user', content: text });
export const call = (id) => ({ type: 'function_call', call_id: id, name: 'fixture_tool', arguments: '{}' });
export const result = (id, output = `result ${id}`) => ({ type: 'function_call_output', call_id: id, output });
export function history(count, prefix = 't') {
  return [user('FIRST_GOAL'), ...Array.from({ length: count }, (_, i) => [call(`${prefix}${i}`), result(`${prefix}${i}`)]).flat()];
}
export const isIndex = (item) => textOf(item).startsWith('[TAAF_INDEX]\n');
export function textOf(item) {
  return typeof item?.content === 'string' ? item.content
    : (item?.content ?? []).filter((p) => ['input_text', 'text'].includes(p.type)).map((p) => p.text).join('');
}
export function blockRows(item) {
  return textOf(item).split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line));
}
export function unpack(input) {
  // Fixture histories contain one plugin index in its designated slot. Tests
  // involving pasted logs assert their raw objects directly, not this helper.
  const indexSlot = input.findLastIndex((item) => textOf(item).startsWith('[TAAF_FREEZE_V2]\n')) + 1;
  return input.flatMap((item, position) => {
    if (indexSlot > 0 && position === indexSlot && isIndex(item)) return [];
    if (!textOf(item).startsWith('[TAAF_FREEZE_V2]\n')) return [item];
    return blockRows(item).map(({ record }) => record);
  });
}
export function deepFreeze(value) {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}
