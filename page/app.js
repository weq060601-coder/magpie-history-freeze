const METRIC_LABELS = {
  model_turns: '模型轮数',
  model_items: '模型条目',
  total_items: '总条数',
  estimated_tokens: '估算 Token',
};

const DEFAULT_POLICY = {
  measuredLimit: 100,
  primaryMetric: 'model_turns',
  maxBlockTextBytes: 24 * 1024,
  hardTotalItems: null,
  hardSingleMsgBytes: null,
  hardBodyBytes: null,
  hardTokenLimit: null,
};

const el = {
  list: document.querySelector('#providers'),
  skeleton: document.querySelector('#skeleton'),
  empty: document.querySelector('#empty'),
  noMatch: document.querySelector('#no-match'),
  errorState: document.querySelector('#error-state'),
  toolbar: document.querySelector('#toolbar'),
  searchWrap: document.querySelector('#search-wrap'),
  search: document.querySelector('#search'),
  selectAll: document.querySelector('#select-all'),
  clearAll: document.querySelector('#clear-all'),
  statPill: document.querySelector('#stat-pill'),
  count: document.querySelector('#selection-count'),
  refresh: document.querySelector('#refresh'),
  retry: document.querySelector('#retry'),
  actionBar: document.querySelector('#action-bar'),
  status: document.querySelector('#status'),
  discard: document.querySelector('#discard'),
  save: document.querySelector('#save'),
  saveSpinner: document.querySelector('#save-spinner'),
  saveLabel: document.querySelector('#save-label'),

  policyToggle: document.querySelector('#policy-toggle'),
  policyPanel: document.querySelector('#policy-panel'),
  policyBadge: document.querySelector('#policy-badge'),
  policySummary: document.querySelector('#policy-summary'),
  budgetFormula: document.querySelector('#budget-formula'),
  barHard: document.querySelector('#bar-hard'),
  barBlock: document.querySelector('#bar-block'),
  barKeep: document.querySelector('#bar-keep'),
  legBlock: document.querySelector('#leg-block'),
  legKeep: document.querySelector('#leg-keep'),
  legTrigger: document.querySelector('#leg-trigger'),
  legHard: document.querySelector('#leg-hard'),
  legAnchor: document.querySelector('#leg-anchor'),
  metricButtons: [...document.querySelectorAll('#metric-group .seg-btn')],
  optLimit: document.querySelector('#opt-limit'),
  errLimit: document.querySelector('#err-limit'),
  optBlockKb: document.querySelector('#opt-block-kb'),
  errBlockKb: document.querySelector('#err-block-kb'),
  optHardItems: document.querySelector('#opt-hard-items'),
  optHardMsg: document.querySelector('#opt-hard-msg'),
  optHardBody: document.querySelector('#opt-hard-body'),
  optHardToken: document.querySelector('#opt-hard-token'),
  resetPolicy: document.querySelector('#reset-policy'),

  proxyToggle: document.querySelector('#proxy-toggle'),
  proxyPanel: document.querySelector('#proxy-panel'),
  copyChips: [...document.querySelectorAll('.code-chip')],
};

let providers = [];
let savedProviders = new Set();
let savedPolicy = { ...DEFAULT_POLICY };
let draftPolicy = { ...DEFAULT_POLICY };
let loading = false;
let saving = false;
let loadFailed = false;
let query = '';
const rowControls = new Map();

function positiveInt(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function selectedProviders(options) {
  return new Set(
    Array.isArray(options?.providers)
      ? options.providers.filter((id) => typeof id === 'string' && id.length > 0)
      : []
  );
}

function normalizePolicy(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const limit = positiveInt(src.measuredLimit, DEFAULT_POLICY.measuredLimit);
  return {
    measuredLimit: limit >= 6 ? limit : DEFAULT_POLICY.measuredLimit,
    primaryMetric: Object.hasOwn(METRIC_LABELS, src.primaryMetric)
      ? src.primaryMetric
      : DEFAULT_POLICY.primaryMetric,
    maxBlockTextBytes: positiveInt(src.maxBlockTextBytes, DEFAULT_POLICY.maxBlockTextBytes),
    hardTotalItems: positiveInt(src.hardTotalItems, null),
    hardSingleMsgBytes: positiveInt(src.hardSingleMsgBytes, null),
    hardBodyBytes: positiveInt(src.hardBodyBytes, null),
    hardTokenLimit: positiveInt(src.hardTokenLimit, null),
  };
}

function policiesEqual(a, b) {
  return Object.keys(DEFAULT_POLICY).every((key) => a[key] === b[key]);
}

function isPolicyCustomized(policy) {
  return !policiesEqual(policy, DEFAULT_POLICY);
}

function serializePolicy(policy) {
  const out = {};
  if (policy.measuredLimit !== DEFAULT_POLICY.measuredLimit) out.measuredLimit = policy.measuredLimit;
  if (policy.primaryMetric !== DEFAULT_POLICY.primaryMetric) out.primaryMetric = policy.primaryMetric;
  if (policy.maxBlockTextBytes !== DEFAULT_POLICY.maxBlockTextBytes) out.maxBlockTextBytes = policy.maxBlockTextBytes;
  if (policy.hardTotalItems) out.hardTotalItems = policy.hardTotalItems;
  if (policy.hardSingleMsgBytes) out.hardSingleMsgBytes = policy.hardSingleMsgBytes;
  if (policy.hardBodyBytes) out.hardBodyBytes = policy.hardBodyBytes;
  if (policy.hardTokenLimit) out.hardTokenLimit = policy.hardTokenLimit;
  return out;
}

function derivePreview(policy) {
  const limit = Math.max(6, policy.measuredLimit);
  const safePeak = Math.max(3, Math.floor(limit * 0.65));
  const hardPeak = Math.max(safePeak, Math.min(limit - 1, Math.floor(limit * 0.9)));
  const keepMin = Math.min(Math.max(2, Math.floor(limit * 0.25)), Math.max(2, safePeak - 1));
  const keepFloor = Math.min(keepMin, Math.max(2, Math.floor(limit * 0.15)));
  const blockSize = Math.max(1, safePeak - keepMin);
  const anchorBytes = Math.min(
    12 * 1024,
    Math.floor(policy.maxBlockTextBytes * 0.5),
    policy.hardSingleMsgBytes ?? Number.MAX_SAFE_INTEGER
  );
  return { limit, safePeak, hardPeak, keepMin, keepFloor, blockSize, anchorBytes };
}

function changedProviders() {
  return [...rowControls].filter(([id, ctrl]) => ctrl.input.checked !== savedProviders.has(id));
}

function optionalInputValid(inputEl) {
  const raw = inputEl.value.trim();
  const ok = raw === '' || positiveInt(raw, null) !== null;
  inputEl.classList.toggle('is-invalid', !ok);
  return ok;
}

function hasInvalidPolicyInput() {
  const rawLimit = el.optLimit.value.trim();
  const limitNum = rawLimit === '' ? DEFAULT_POLICY.measuredLimit : Number(rawLimit);
  const limitOk = Number.isInteger(limitNum) && limitNum >= 6;
  el.optLimit.classList.toggle('is-invalid', !limitOk);
  el.errLimit.hidden = limitOk;

  const rawKb = el.optBlockKb.value.trim();
  const kbNum = rawKb === '' ? 24 : Number(rawKb);
  const kbOk = Number.isInteger(kbNum) && kbNum >= 4;
  el.optBlockKb.classList.toggle('is-invalid', !kbOk);
  el.errBlockKb.hidden = kbOk;

  const optOk = [el.optHardItems, el.optHardMsg, el.optHardBody, el.optHardToken]
    .every((node) => optionalInputValid(node));

  return !limitOk || !kbOk || !optOk;
}

function readDraftPolicyFromInputs() {
  const rawLimit = el.optLimit.value.trim();
  const rawKb = el.optBlockKb.value.trim();
  draftPolicy = {
    ...draftPolicy,
    measuredLimit: rawLimit === '' ? DEFAULT_POLICY.measuredLimit : Number(rawLimit),
    maxBlockTextBytes: (rawKb === '' ? 24 : Number(rawKb)) * 1024,
    hardTotalItems: positiveInt(el.optHardItems.value.trim(), null),
    hardSingleMsgBytes: positiveInt(el.optHardMsg.value.trim(), null),
    hardBodyBytes: positiveInt(el.optHardBody.value.trim(), null),
    hardTokenLimit: positiveInt(el.optHardToken.value.trim(), null),
  };
}

function writePolicyInputs(policy) {
  el.optLimit.value = policy.measuredLimit === DEFAULT_POLICY.measuredLimit ? '' : String(policy.measuredLimit);
  el.optBlockKb.value = policy.maxBlockTextBytes === DEFAULT_POLICY.maxBlockTextBytes
    ? ''
    : String(Math.max(1, Math.round(policy.maxBlockTextBytes / 1024)));
  el.optHardItems.value = policy.hardTotalItems ? String(policy.hardTotalItems) : '';
  el.optHardMsg.value = policy.hardSingleMsgBytes ? String(policy.hardSingleMsgBytes) : '';
  el.optHardBody.value = policy.hardBodyBytes ? String(policy.hardBodyBytes) : '';
  el.optHardToken.value = policy.hardTokenLimit ? String(policy.hardTokenLimit) : '';
  for (const btn of el.metricButtons) {
    btn.setAttribute('aria-checked', String(btn.dataset.metric === policy.primaryMetric));
  }
  hasInvalidPolicyInput();
  renderPolicySummary();
}

function renderPolicySummary() {
  const validPolicy = {
    ...draftPolicy,
    measuredLimit: Number.isInteger(draftPolicy.measuredLimit) && draftPolicy.measuredLimit >= 6
      ? draftPolicy.measuredLimit
      : DEFAULT_POLICY.measuredLimit,
    maxBlockTextBytes: Number.isInteger(draftPolicy.maxBlockTextBytes) && draftPolicy.maxBlockTextBytes >= 1024
      ? draftPolicy.maxBlockTextBytes
      : DEFAULT_POLICY.maxBlockTextBytes,
  };
  const p = derivePreview(validPolicy);
  const label = METRIC_LABELS[validPolicy.primaryMetric] || '模型轮数';
  const anchorKb = p.anchorBytes >= 1024
    ? `${(p.anchorBytes / 1024).toFixed(p.anchorBytes % 1024 === 0 ? 0 : 1)} KB`
    : `${p.anchorBytes} B`;

  el.policySummary.textContent =
    `${label} · 上限 ${p.limit} · ${p.safePeak} 触发 · 块长 ${p.blockSize} · 保留尾部 ${p.keepMin}`;
  el.budgetFormula.textContent = `硬上限 ${p.hardPeak} / ${p.limit} · 重试保底 ${p.keepFloor}`;
  el.legBlock.textContent = String(p.blockSize);
  el.legKeep.textContent = String(p.keepMin);
  el.legTrigger.textContent = String(p.safePeak);
  el.legHard.textContent = String(p.hardPeak);
  el.legAnchor.textContent = anchorKb;
  el.policyBadge.hidden = !isPolicyCustomized(validPolicy);

  const hardW = Math.round((p.hardPeak / p.limit) * 1000);
  const blockW = Math.max(20, Math.round((p.blockSize / p.limit) * 1000));
  const keepX = Math.min(980, blockW + 6);
  const keepW = Math.max(16, Math.round((p.keepMin / p.limit) * 1000) - 6);
  el.barHard.setAttribute('width', String(hardW));
  el.barBlock.setAttribute('width', String(blockW));
  el.barKeep.setAttribute('x', String(keepX));
  el.barKeep.setAttribute('width', String(keepW));
}

function totalDirtyCount() {
  const provDiff = changedProviders().length;
  const polDiff = policiesEqual(draftPolicy, savedPolicy) ? 0 : 1;
  return provDiff + polDiff;
}

function setStatus(message, tone = 'idle') {
  el.status.textContent = message;
  el.actionBar.classList.remove('is-ok', 'is-dirty', 'is-error');
  if (tone === 'ok') el.actionBar.classList.add('is-ok');
  else if (tone === 'dirty') el.actionBar.classList.add('is-dirty');
  else if (tone === 'error') el.actionBar.classList.add('is-error');
}

function updateUIState(statusOverride = null) {
  const enabled = [...rowControls.values()].filter((c) => c.input.checked).length;
  const total = rowControls.size;
  el.count.textContent = loadFailed ? '读取失败' : `已启用 ${enabled} / ${total}`;
  el.statPill.classList.toggle('is-active', !loadFailed && enabled > 0);

  for (const [id, ctrl] of rowControls) {
    const isChecked = ctrl.input.checked;
    const isDirty = isChecked !== savedProviders.has(id);
    ctrl.item.classList.toggle('is-enabled', isChecked);
    ctrl.item.classList.toggle('is-dirty', isDirty);
    ctrl.dirtyTag.hidden = !isDirty;
    ctrl.input.setAttribute('aria-checked', String(isChecked));
  }

  const dirty = totalDirtyCount();
  const invalid = hasInvalidPolicyInput();
  el.discard.hidden = dirty === 0 || loading || saving;
  el.save.disabled = loading || saving || dirty === 0 || invalid;
  el.selectAll.disabled = loading || saving || total === 0 || enabled === total;
  el.clearAll.disabled = loading || saving || enabled === 0;
  el.refresh.disabled = loading || saving;
  el.refresh.classList.toggle('is-spinning', loading);

  if (statusOverride) {
    setStatus(statusOverride.text, statusOverride.tone);
  } else if (!loading && !saving && !loadFailed) {
    if (invalid) setStatus('请先修正策略参数中的无效数值', 'error');
    else if (dirty > 0) setStatus(`有 ${dirty} 项未保存更改`, 'dirty');
    else setStatus('所有配置已同步', 'idle');
  }
}

function applyFilter() {
  const q = query.trim().toLowerCase();
  let visible = 0;
  for (const ctrl of rowControls.values()) {
    const match = !q || ctrl.searchText.includes(q);
    ctrl.item.hidden = !match;
    if (match) visible++;
  }
  el.noMatch.hidden = !(rowControls.size > 0 && visible === 0);
}

function avatarGlyph(name) {
  const clean = (name || '?').trim();
  const chars = Array.from(clean);
  if (!chars.length) return '?';
  const first = chars[0];
  if (/^[a-z0-9]$/i.test(first) && chars[1] && /^[a-z0-9]$/i.test(chars[1])) {
    return (first + chars[1]).toUpperCase();
  }
  return first.toUpperCase();
}

function renderProviders() {
  el.list.replaceChildren();
  rowControls.clear();

  const names = new Map(providers.map(({ id, name }) => [id, name || id]));
  for (const id of savedProviders) {
    if (!names.has(id)) names.set(id, id);
  }
  const activeIds = new Set(providers.map(({ id }) => id));

  for (const [id, name] of names) {
    const missing = !activeIds.has(id);
    const li = document.createElement('li');
    li.className = missing ? 'provider-item is-missing' : 'provider-item';

    const label = document.createElement('label');
    label.className = 'provider-row';

    const left = document.createElement('div');
    left.className = 'provider-left';

    const avatar = document.createElement('span');
    avatar.className = 'avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = avatarGlyph(name);

    const info = document.createElement('div');
    info.className = 'provider-info';

    const nameLine = document.createElement('div');
    nameLine.className = 'provider-name-line';

    const title = document.createElement('strong');
    title.className = 'provider-name';
    title.textContent = name;

    const dirtyTag = document.createElement('span');
    dirtyTag.className = 'tag tag-dirty';
    dirtyTag.textContent = '未保存';
    dirtyTag.hidden = true;

    nameLine.append(title, dirtyTag);

    if (missing) {
      const missingTag = document.createElement('span');
      missingTag.className = 'tag tag-missing';
      missingTag.textContent = '列表外残留';
      nameLine.append(missingTag);
    }

    const detail = document.createElement('small');
    detail.className = 'provider-id';
    detail.textContent = missing ? `${id} · 当前供应商列表未显示` : id;
    detail.hidden = !missing && name === id;

    info.append(nameLine, detail);
    left.append(avatar, info);

    const switchWrap = document.createElement('span');
    switchWrap.className = 'switch';

    const input = document.createElement('input');
    input.className = 'switch-input';
    input.type = 'checkbox';
    input.setAttribute('role', 'switch');
    input.checked = savedProviders.has(id);
    input.addEventListener('change', () => updateUIState());

    const track = document.createElement('span');
    track.className = 'switch-track';
    track.setAttribute('aria-hidden', 'true');

    switchWrap.append(input, track);
    label.append(left, switchWrap);
    li.append(label);
    el.list.append(li);

    rowControls.set(id, {
      item: li,
      input,
      dirtyTag,
      searchText: `${name} ${id}`.toLowerCase(),
    });
  }

  const hasItems = rowControls.size > 0;
  el.skeleton.hidden = true;
  el.errorState.hidden = true;
  el.list.hidden = !hasItems;
  el.empty.hidden = hasItems;
  el.toolbar.hidden = !hasItems;
  el.searchWrap.hidden = rowControls.size < 4;

  applyFilter();
  updateUIState();
}

function setControlsDisabled(disabled) {
  for (const ctrl of rowControls.values()) ctrl.input.disabled = disabled;
  for (const btn of el.metricButtons) btn.disabled = disabled;
  el.optLimit.disabled = disabled;
  el.optBlockKb.disabled = disabled;
  el.optHardItems.disabled = disabled;
  el.optHardMsg.disabled = disabled;
  el.optHardBody.disabled = disabled;
  el.optHardToken.disabled = disabled;
  el.resetPolicy.disabled = disabled;
}

async function load(force = false) {
  if (loading || saving) return;
  if (!force && totalDirtyCount() > 0) {
    setStatus('有未保存更改，请先保存或放弃后再刷新', 'dirty');
    return;
  }

  loading = true;
  loadFailed = false;
  setControlsDisabled(true);
  if (rowControls.size === 0) {
    el.skeleton.hidden = false;
    el.list.hidden = true;
    el.empty.hidden = true;
    el.errorState.hidden = true;
  }
  updateUIState({ text: '正在读取供应商…', tone: 'idle' });

  let finalStatus = { text: '所有配置已同步', tone: 'idle' };
  try {
    if (typeof magpie === 'undefined') throw new Error('Magpie bridge unavailable');
    await magpie.ready;
    const [available, options] = await Promise.all([
      magpie.read('providers:list'),
      magpie.options.get(),
    ]);
    providers = Array.isArray(available) ? available : [];
    savedProviders = selectedProviders(options);
    savedPolicy = normalizePolicy(options?.policy);
    draftPolicy = { ...savedPolicy };
    writePolicyInputs(draftPolicy);
    renderProviders();
  } catch {
    loadFailed = true;
    el.skeleton.hidden = true;
    el.list.hidden = true;
    el.empty.hidden = true;
    el.toolbar.hidden = true;
    el.errorState.hidden = false;
    finalStatus = { text: '读取失败，请点击重新读取', tone: 'error' };
  } finally {
    loading = false;
    setControlsDisabled(false);
    updateUIState(finalStatus);
  }
}

async function saveChanges() {
  if (loading || saving || totalDirtyCount() === 0 || hasInvalidPolicyInput()) return;
  const provChanges = changedProviders();
  const policyChanged = !policiesEqual(draftPolicy, savedPolicy);

  saving = true;
  setControlsDisabled(true);
  el.saveSpinner.hidden = false;
  el.saveLabel.textContent = '保存中…';
  updateUIState({ text: '正在保存配置…', tone: 'idle' });

  let finalStatus = { text: '已保存，对后续请求立即生效', tone: 'ok' };
  try {
    const latest = (await magpie.options.get()) || {};
    const enabled = selectedProviders(latest);
    for (const [id, ctrl] of provChanges) {
      if (ctrl.input.checked) enabled.add(id);
      else enabled.delete(id);
    }

    const nextOptions = { ...latest, providers: [...enabled] };
    if (policyChanged) {
      const serialized = serializePolicy(draftPolicy);
      if (Object.keys(serialized).length > 0) {
        nextOptions.policy = serialized;
      } else {
        delete nextOptions.policy;
      }
    }

    const updated = await magpie.options.set(nextOptions);
    savedProviders = selectedProviders(updated);
    savedPolicy = normalizePolicy(updated?.policy);
    draftPolicy = { ...savedPolicy };
    writePolicyInputs(draftPolicy);
    renderProviders();
  } catch {
    finalStatus = { text: '保存失败，当前更改已保留，请重试', tone: 'error' };
  } finally {
    saving = false;
    el.saveSpinner.hidden = true;
    el.saveLabel.textContent = '保存更改';
    setControlsDisabled(false);
    updateUIState(finalStatus);
  }
}

function discardChanges() {
  if (loading || saving) return;
  for (const [id, ctrl] of rowControls) {
    ctrl.input.checked = savedProviders.has(id);
  }
  draftPolicy = { ...savedPolicy };
  writePolicyInputs(draftPolicy);
  updateUIState({ text: '已还原未保存的更改', tone: 'idle' });
}

function wireAccordion(trigger, panel) {
  trigger.addEventListener('click', () => {
    const expanded = trigger.getAttribute('aria-expanded') === 'true';
    trigger.setAttribute('aria-expanded', String(!expanded));
    panel.hidden = expanded;
  });
}

wireAccordion(el.policyToggle, el.policyPanel);
wireAccordion(el.proxyToggle, el.proxyPanel);

el.search.addEventListener('input', () => {
  query = el.search.value;
  applyFilter();
});

el.selectAll.addEventListener('click', () => {
  for (const ctrl of rowControls.values()) {
    if (!ctrl.item.hidden) ctrl.input.checked = true;
  }
  updateUIState();
});

el.clearAll.addEventListener('click', () => {
  for (const ctrl of rowControls.values()) {
    if (!ctrl.item.hidden) ctrl.input.checked = false;
  }
  updateUIState();
});

for (const btn of el.metricButtons) {
  btn.addEventListener('click', () => {
    draftPolicy = { ...draftPolicy, primaryMetric: btn.dataset.metric };
    for (const other of el.metricButtons) {
      other.setAttribute('aria-checked', String(other === btn));
    }
    renderPolicySummary();
    updateUIState();
  });
}

for (const input of [el.optLimit, el.optBlockKb, el.optHardItems, el.optHardMsg, el.optHardBody, el.optHardToken]) {
  input.addEventListener('input', () => {
    readDraftPolicyFromInputs();
    renderPolicySummary();
    updateUIState();
  });
}

el.resetPolicy.addEventListener('click', () => {
  draftPolicy = { ...DEFAULT_POLICY };
  writePolicyInputs(draftPolicy);
  updateUIState();
});

for (const chip of el.copyChips) {
  chip.addEventListener('click', async () => {
    const text = chip.dataset.copy || '';
    const hint = chip.querySelector('.copy-hint');
    try {
      await navigator.clipboard.writeText(text);
      chip.classList.add('is-copied');
      if (hint) hint.textContent = '已复制';
      setTimeout(() => {
        chip.classList.remove('is-copied');
        if (hint) hint.textContent = '复制';
      }, 1600);
    } catch {
      if (hint) hint.textContent = '手动选中复制';
      setTimeout(() => {
        if (hint) hint.textContent = '复制';
      }, 1800);
    }
  });
}

el.save.addEventListener('click', saveChanges);
el.discard.addEventListener('click', discardChanges);
el.retry.addEventListener('click', () => load(true));
el.refresh.addEventListener('click', () => load(false));

document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault();
    saveChanges();
  }
});

if (typeof magpie !== 'undefined') {
  magpie.onVisibility?.((visible) => {
    if (visible) load(false);
  });
}

renderPolicySummary();
load(true);
