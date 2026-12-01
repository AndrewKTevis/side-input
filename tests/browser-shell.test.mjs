import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { webcrypto } from 'node:crypto';
import { apiErrorText, resolveLanguage, translate } from '../public/i18n.js';
import { drawingColors } from '../public/palette.js';

// These are JS integration tests, not a browser or visual-layout test. The actual
// client script runs against a small DOM adapter and a simulated HTTP API.
const source = (await readFile(new URL('../public/app.js', import.meta.url), 'utf8'))
  .replace("import { DrawingSurface } from './canvas.js';", 'class DrawingSurface {}')
  .replace("import { drawingColors } from './palette.js';", '')
  .replace("import { apiErrorText, resolveLanguage, translate } from './i18n.js';", '')
  .replace("import { EmbeddedViewport, observeShellViewport } from './viewport.js';", 'class EmbeddedViewport {} function observeShellViewport() {}');
const tick = async () => { for (let i = 0; i < 7; i++) await new Promise(resolve => setImmediate(resolve)); };

function environment({ hash = '', role = 'device', activeSessionId = null, sessions = [], details = [], backend: sharedBackend, storage: sharedStorage, faults = {}, locale = 'en-US', languagePreference } = {}) {
  const elements = new Map(), requests = [], histories = [], timers = new Set(), streams = new Set();
  const focused = [];
  const backend = sharedBackend || { records: new Map(details.map(session => [session.id, structuredClone(session)])), receipts: new Map() };
  const { records, receipts } = backend;
  let disposed = false;
  const element = selector => {
    if (elements.has(selector)) return elements.get(selector);
    const classes = new Set();
    const el = { innerHTML: '', textContent: '', value: '', hidden: false, disabled: false, open: false,
      style: {}, dataset: {}, attributes: {}, listeners: {}, classList: { contains: c => classes.has(c), add: c => classes.add(c), remove: c => classes.delete(c), toggle(c, yes) { const add = yes ?? !classes.has(c); add ? classes.add(c) : classes.delete(c); } },
      addEventListener(type, fn) { this.listeners[type] = fn; }, removeEventListener() {}, setAttribute(k, v) { this.attributes[k] = v; }, removeAttribute(k) { delete this.attributes[k]; },
      querySelector: name => element(`${selector} ${name}`), querySelectorAll: () => [],
      focus() { focused.push(selector); }, append() {}, replaceChildren() {}, remove() {}, click() {},
      showModal() { this.open = true; }, close() { this.open = false; },
    };
    elements.set(selector, el); return el;
  };
  const makeStorage = () => { const data = new Map(); return { failing: false, getItem: key => data.get(key) ?? null, setItem(key, value) { if (this.failing) throw new Error('Quota exceeded'); data.set(key, value); }, removeItem: key => data.delete(key) }; };
  const localStorage = sharedStorage?.localStorage || makeStorage(), sessionStorage = sharedStorage?.sessionStorage || makeStorage();
  if (languagePreference) localStorage.setItem('side-input.language', languagePreference);
  const document = { querySelector: element, querySelectorAll: () => [], addEventListener() {}, documentElement: { dataset: {} }, visibilityState: 'visible', createElement: tag => element(`created:${tag}`), createTextNode: text => ({ textContent: text }) };
  const location = { hash, pathname: '/', search: '', origin: 'http://192.168.1.10:43127', host: '192.168.1.10:43127' };
  const history = { replaceState(a, b, path) { histories.push(path); location.hash = ''; } };
  const fetch = async (path, options = {}) => {
    if (disposed) throw new Error('Disposed');
    requests.push({ path, ...options, json: typeof options.body === 'string' ? JSON.parse(options.body) : null });
    let data;
    if (path === '/api/pair') {
      if (faults.pairCodeRequired && !JSON.parse(options.body).code) {
        return { status: 401, ok: false, json: async () => ({ error: { code: 'PAIR_CODE_REQUIRED', message: '需要配对码' } }) };
      }
      data = { token: 'paired-test-token', device: { id: 'device-test', name: 'Test iPad' } };
    }
    else if (path === '/api/discovery') data = { local: { id: 'local', name: 'Test PC', url: location.origin, requiresCode: false }, peers: [] };
    else if (path === '/api/state') data = { role, sessions: records.size ? [...records.values()].map(s => ({ ...structuredClone(s), draft: undefined, result: undefined, noteCount: s.notes?.length || 0 })) : sessions, activeSessionId, device: { id: 'device-test', name: 'Test iPad' } };
    else if (path === '/api/admin/status') data = { devices: [], pairing: { code: '654321', expiresAt: new Date(Date.now() + 300000).toISOString() }, urls: ['http://192.168.1.10:43127'], connections: 0 };
    else if (path === '/api/logout') data = { ok: true };
    else if (path === '/api/assets') data = { id: 'asset-test', url: '/api/assets/asset-test' };
    else if (path === '/api/events') {
      let closed = false;
      const body = new ReadableStream({ start(controller) {
        const finish = () => { if (!closed) { closed = true; controller.close(); streams.delete(finish); } };
        streams.add(finish); options.signal?.addEventListener('abort', finish, { once: true });
        controller.enqueue(new TextEncoder().encode(': connected\n\n'));
      } });
      return { status: 200, ok: true, body };
    } else if (/^\/api\/sessions\/[^/]+(?:\/(?:draft|submit))?$/.test(path)) {
      const [, id, action] = path.match(/^\/api\/sessions\/([^/]+)(?:\/(draft|submit))?$/);
      const record = records.get(id); if (!record) throw new Error('Unknown test session');
      if (!action) data = structuredClone(record);
      else {
        const body = JSON.parse(options.body);
        const receipt = action === 'draft' && body.saveId && receipts.get(body.saveId);
        if (receipt) { assert.equal(JSON.stringify(body), receipt.body); data = receipt.result; }
        else if (action === 'submit' && record.result?.submissionId === body.submissionId) data = structuredClone(record);
        else {
          if (record.status !== 'open' || body.baseDraftVersion !== (record.draftVersion || 0)) return { ok: false, status: 409, json: async () => ({ error: { code: 'DRAFT_CONFLICT', message: '另一台设备已保存更新。' } }) };
          if (action === 'draft') {
            record.draftVersion = (record.draftVersion || 0) + 1; record.draft = { data: body.data, savedAt: new Date().toISOString() };
            data = { draftVersion: record.draftVersion, revision: record.revision, savedAt: record.draft.savedAt };
            if (body.saveId) receipts.set(body.saveId, { body: JSON.stringify(body), result: structuredClone(data) });
            if (faults.dropDraftAck) { faults.dropDraftAck--; throw new Error('Draft acknowledgement lost'); }
          } else {
            if (faults.failBeforeSubmit) { faults.failBeforeSubmit--; throw new Error('Disconnected before submit'); }
            record.status = 'completed'; record.result = { outputName: record.outputName || record.title, data: body.data, submissionId: body.submissionId }; record.draft = null; data = structuredClone(record);
            if (faults.dropSubmitAck) { faults.dropSubmitAck--; throw new Error('Submit acknowledgement lost'); }
          }
        }
      }
    } else throw new Error(`Unexpected request: ${path}`);
    return { status: 200, ok: true, json: async () => data };
  };
  const context = {
    console, document, location, history, localStorage, sessionStorage, apiErrorText, resolveLanguage, translate, drawingColors,
    navigator: { userAgent: 'iPad', maxTouchPoints: 5, onLine: true, language: locale }, screen: { width: 1024, height: 768 },
    window: { addEventListener() {}, devicePixelRatio: 2, isSecureContext: false },
    fetch, crypto: webcrypto, URL, URLSearchParams, TextDecoder, TextEncoder, AbortController, Uint8Array, structuredClone, Blob,
    setTimeout(fn, delay) { if (disposed) return 0; const timer = setTimeout(() => { timers.delete(timer); fn(); }, delay); timers.add(timer); return timer; },
    clearTimeout(timer) { clearTimeout(timer); timers.delete(timer); },
  };
  const sandbox = vm.createContext(context);
  vm.runInContext(source, sandbox, { filename: 'public/app.js' });
  return { element, requests, histories, focused, localStorage, sessionStorage,
    setActiveSession(id) { activeSessionId = id; },
    records, backend, storage: { localStorage, sessionStorage }, evaluate: code => vm.runInContext(code, sandbox),
    dispose() { disposed = true; for (const close of streams) close(); for (const timer of timers) clearTimeout(timer); timers.clear(); },
  };
}

test('pairing deep link is scrubbed, pairs once, remembers device token, then revokes on forget', async () => {
  const env = environment({ hash: '#pair=123456' });
  try {
    await tick();
    assert.deepEqual(env.histories, ['/']);
    assert.match(env.element('#app').innerHTML, /value="123456"/);
    env.element('#pair-code').value = '123456';
    await env.element('#pair-form').listeners.submit({ preventDefault() {}, currentTarget: env.element('#pair-form') });
    await tick();
    assert.equal(env.requests.filter(r => r.path === '/api/pair').length, 1);
    const pair = env.requests.find(r => r.path === '/api/pair');
    assert.equal(pair.json.code, '123456'); assert.ok(!('name' in pair.json));
    assert.equal(env.localStorage.getItem('touchbridge.device'), 'paired-test-token');
    assert.ok(env.requests.some(r => r.path === '/api/state' && r.headers.Authorization === 'Bearer paired-test-token'));
    assert.match(env.element('#app').innerHTML, /app-shell/);
    env.element('#settings').onclick();
    await env.element('#forget-device').onclick(); await tick();
    assert.ok(env.requests.some(r => r.path === '/api/logout' && r.method === 'POST'));
    assert.equal(env.localStorage.getItem('touchbridge.device'), null);
    assert.match(env.element('#app').innerHTML, /pair-screen/);
  } finally { env.dispose(); }
});

test('a direct connection goes to the task list without requesting a name or code', async () => {
  const env = environment({ hash: '#connect' });
  try {
    await tick();
    assert.deepEqual(env.histories, ['/']);
    const pair = env.requests.find(r => r.path === '/api/pair');
    assert.deepEqual(Object.keys(pair.json), ['capabilities']);
    assert.match(env.element('#app').innerHTML, /app-shell/);
  } finally { env.dispose(); }
});

test('the computer address directly opens its single session or offers session selection', async () => {
  const first = reviewSession();
  const single = environment({ details: [first] });
  const multiple = environment({ details: [first, { ...first, id: 'other', title: '另一个 Agent 会话' }], activeSessionId: first.id });
  try {
    await tick();
    assert.equal(single.evaluate('state.current.id'), first.id);
    assert.ok(!single.requests.some(request => request.path === '/api/discovery'));
    assert.equal(multiple.evaluate('state.current'), null);
    assert.match(multiple.element('#app').innerHTML, /Sessions/);
    assert.equal(multiple.element('#sidebar').classList.contains('open'), true);
    assert.match(multiple.element('#session-list').innerHTML, /另一个 Agent 会话/);
    assert.ok(!multiple.requests.some(request => request.path === '/api/discovery'));
    assert.deepEqual(single.focused, []);
    assert.deepEqual(multiple.focused, []);
    single.element('#menu-button').onclick();
    assert.equal(single.focused.at(-1), '#close-list');
  } finally { single.dispose(); multiple.dispose(); }
});

test('only English and Chinese are offered, and a saved choice takes precedence over the browser locale', async () => {
  const first = reviewSession();
  const views = [
    [environment({ details: [first] }), 'en', 'Send'],
    [environment({ details: [first], locale: 'zh-TW' }), 'zh-CN', '发送'],
    [environment({ details: [first], locale: 'fr-FR' }), 'en', 'Send'],
    [environment({ details: [first], languagePreference: 'zh', locale: 'en-US' }), 'zh-CN', '发送'],
    [environment({ details: [first], languagePreference: 'en', locale: 'zh-CN' }), 'en', 'Send'],
    [environment({ details: [first], languagePreference: 'auto', locale: 'zh-CN' }), 'zh-CN', '发送'],
  ];
  try {
    await tick();
    for (const [view, lang, send] of views) {
      assert.equal(view.evaluate('document.documentElement.lang'), lang);
      assert.ok(view.element('#task-actions').innerHTML.includes(`>${send}<`));
      assert.ok(view.element('#task-heading').innerHTML.includes(first.title));
      const buttons = [...view.evaluate('languageButtons()').matchAll(/data-language="([^"]+)" aria-pressed="([^"]+)"/g)];
      assert.deepEqual(buttons.map(([, code, selected]) => [code, selected]), [
        ['en', String(lang === 'en')],
        ['zh', String(lang === 'zh-CN')],
      ]);
    }
  } finally { for (const [view] of views) view.dispose(); }
});

test('a push offers the active session until dismissed or opened without replacing the open draft', async () => {
  const first = reviewSession();
  const pushed = { ...first, id: 'pushed-review', title: 'Pushed review' };
  const env = environment({ hash: `#session=${first.id}`, details: [first, pushed], activeSessionId: first.id, locale: 'ja-JP' });
  try {
    await tick();
    assert.equal(env.evaluate('document.documentElement.lang'), 'en');
    assert.match(env.element('#task-actions').innerHTML, />Send</);
    assert.doesNotMatch(env.evaluate(`sessionRow(state.sessions.find(item => item.id === '${first.id}'))`), /unopened-dot/);
    assert.match(env.evaluate("sessionRow(state.sessions.find(item => item.id === 'pushed-review'))"), /unopened-dot/);
    env.setActiveSession(pushed.id);
    await env.evaluate('refreshState()');
    assert.equal(env.evaluate('state.current.id'), first.id);
    assert.equal(env.element('#session-offer').hidden, false);
    assert.equal(env.element('#offer-title').textContent, pushed.title);
    env.element('#close-offer').onclick();
    await env.evaluate('refreshState()');
    assert.equal(env.element('#session-offer').hidden, true);
    await env.evaluate('activationHint = { sessionId: "pushed-review" }; refreshState()');
    assert.equal(env.element('#session-offer').hidden, false);
    env.element('#open-offer').onclick();
    await tick();
    assert.equal(env.evaluate('state.current.id'), pushed.id);
    assert.equal(env.element('#session-offer').hidden, true);
    assert.doesNotMatch(env.evaluate("sessionRow(state.sessions.find(item => item.id === 'pushed-review'))"), /unopened-dot/);
    assert.ok(JSON.parse(env.localStorage.getItem('side-input.opened-sessions')).includes('pushed-review'));
  } finally { env.dispose(); }
});

test('a session QR opens its own session after a required code even when another is active', async () => {
  const first = reviewSession();
  const env = environment({ hash: '#session=other', details: [first, { ...first, id: 'other' }],
    activeSessionId: first.id, faults: { pairCodeRequired: true } });
  try {
    await tick();
    assert.match(env.element('#app').innerHTML, /Connect to this computer/);
    assert.doesNotMatch(env.element('#app').innerHTML, /Nearby computers/);
    env.element('#pair-code').value = '123456';
    await env.element('#pair-form').listeners.submit({ preventDefault() {}, currentTarget: env.element('#pair-form') });
    await tick();
    assert.equal(env.evaluate('state.current.id'), 'other');
    assert.deepEqual(env.histories, ['/']);
    assert.ok(!env.requests.some(request => request.path === '/api/discovery'));
  } finally { env.dispose(); }
});

test('admin fragment only persists in session storage and task names and details are escaped', async () => {
  const env = environment({ hash: '#admin=admin-test-secret', role: 'admin', details: [
    { id: 'session-test', kind: 'choice', title: '<img src=x onerror=alert(1)> \u00b7 草稿', instructions: '内部操作指引',
      ui: { panel: { text: '<script>bad()</script>' } },
      status: 'open', revision: 1, updatedAt: new Date().toISOString(), notes: [], config: { options: [{ id: 'a', label: 'A' }] } },
  ] });
  try {
    await tick();
    assert.deepEqual(env.histories, ['/']);
    assert.equal(env.sessionStorage.getItem('touchbridge.admin'), 'admin-test-secret');
    assert.equal(env.localStorage.getItem('touchbridge.device'), null);
    assert.ok(env.requests.some(r => r.path === '/api/admin/status' && r.headers.Authorization === 'Bearer admin-test-secret'));
    assert.match(env.element('#session-list').innerHTML, /&lt;img src=x onerror=alert\(1\)&gt; 草稿/);
    assert.doesNotMatch(env.element('#main').innerHTML, /data-session/);
    assert.doesNotMatch(env.element('#main').innerHTML, /bad\(\)/);
    await env.evaluate('openSession("session-test")');
    assert.match(env.element('#task-heading').innerHTML, /&lt;img src=x onerror=alert\(1\)&gt; 草稿/);
    assert.match(env.element('#note-panel').innerHTML, /&lt;script&gt;bad\(\)&lt;\/script&gt;/);
    assert.doesNotMatch(env.element('#note-panel').innerHTML, /内部操作指引/);
    assert.match(env.element('#note-panel').innerHTML, /<footer[^>]*>[\s\S]*id="download-result"/);
    assert.doesNotMatch(env.element('#main').innerHTML, /download-result/);
    assert.doesNotMatch(env.element('#app').innerHTML, /admin-test-secret/);
  } finally { env.dispose(); }
});

test('a clean desktop reflects tablet drafts; divergent local edits cannot overwrite them and latest can be loaded explicitly', async () => {
  const env = environment({ hash: '#admin=admin-test-secret', role: 'admin', details: [{
    id: 'review', kind: 'choice', title: '共同审阅', instructions: '', owner: '', notes: [], revision: 1,
    draftVersion: 0, stateVersion: 0, status: 'open', draft: null, result: null,
    config: { multiple: false, options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] },
  }] });
  try {
    await tick(); await env.evaluate('openSession("review")');
    const record = env.records.get('review');
    record.draftVersion = 1; record.draft = { data: { selected: ['b'], note: '来自 iPad' }, savedAt: new Date().toISOString() };
    await env.evaluate('refreshState()');
    assert.equal(env.evaluate('state.current.draftVersion'), 1);
    assert.equal(env.evaluate('currentData.selected[0]'), 'b');
    assert.equal(env.evaluate('currentData.note'), '来自 iPad');

    env.evaluate('currentData = {selected:["a"],note:"电脑的未保存修改"}; changed();');
    record.draftVersion = 2; record.draft.data = { selected: ['b'], note: 'iPad 的第二版' };
    await env.evaluate('refreshState()');
    assert.equal(env.evaluate('currentData.selected[0]'), 'a');
    assert.equal(env.evaluate('state.current.draftVersion'), 1);
    await assert.rejects(env.evaluate('saveDraftNow(true)'), error => error.code === 'DRAFT_CONFLICT');
    assert.equal(env.requests.filter(r => r.path === '/api/sessions/review/draft').at(-1).json.baseDraftVersion, 1);
    assert.equal(record.draft.data.note, 'iPad 的第二版');

    await env.evaluate('openSession("review", {force:true, remote:true})');
    assert.equal(env.evaluate('state.current.draftVersion'), 2);
    assert.equal(env.evaluate('currentData.note'), 'iPad 的第二版');
    await env.evaluate('submitCurrent()');
    const submit = env.requests.find(r => r.path === '/api/sessions/review/submit');
    assert.equal(submit.json.baseDraftVersion, 2);
    assert.equal(submit.json.data.note, 'iPad 的第二版');
    assert.equal(record.status, 'completed');
  } finally { env.dispose(); }
});

const reviewSession = () => ({
  id: 'review', kind: 'choice', title: '连接恢复测试', instructions: '', owner: '', notes: [], revision: 1,
  draftVersion: 0, stateVersion: 0, status: 'open', draft: null, result: null,
  config: { multiple: false, options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] },
});

test('the task list is pending-only and a submitted task is accessible only as its current receipt', async () => {
  const pending = { ...reviewSession(), title: '待审阅方案', outputName: '交付的方案' };
  const previous = { ...reviewSession(), id: 'old', title: '上一次的任务', status: 'completed', result: { data: { selected: ['a'] } } };
  const next = { ...reviewSession(), id: 'next', title: '下一条任务' };
  const env = environment({ hash: '#connect', details: [pending, previous, next], activeSessionId: previous.id });
  try {
    await tick();
    assert.equal(env.evaluate('state.view'), 'idle');
    assert.ok(!env.requests.some(r => r.path === '/api/sessions/old'));
    assert.match(env.element('#session-list').innerHTML, /待审阅方案/);
    assert.doesNotMatch(env.element('#main').innerHTML, /data-session/);
    assert.match(env.element('#app').innerHTML, /id="menu-button"[^>]*>[\s\S]*?icon\.svg/);
    assert.doesNotMatch(env.element('#app').innerHTML, /id="brand-home"|id="home-button"/);
    assert.doesNotMatch(env.element('#main').innerHTML + env.element('#session-list').innerHTML, /上一次的任务/);
    await env.evaluate('openSession("review")');
    assert.match(env.element('#task-actions').innerHTML, />Send</);
    await env.evaluate('submitData({selected:["b"],note:"接受本次结果"})');
    assert.match(env.element('#task-heading').innerHTML, /交付的方案/);
    assert.match(env.element('#task-actions').innerHTML, />Sent</);
    assert.doesNotMatch(env.element('#task-actions').innerHTML, /Back to pending|data-session/);
    assert.doesNotMatch(env.element('#session-list').innerHTML, /待审阅方案/);
    env.evaluate('setSidebar(true)');
    assert.equal(env.evaluate('state.current.id'), 'review');
    await env.evaluate('openSession("next")');
    await env.evaluate('openSession("review")');
    assert.equal(env.evaluate('state.current.id'), 'next');
    assert.doesNotMatch(env.element('#task-heading').innerHTML, /交付的方案/);
  } finally { env.dispose(); }
});

async function readyReview(options = {}) {
  const env = environment({ hash: '#admin=admin-test-secret', role: 'admin', details: [reviewSession()], ...options });
  await tick(); await env.evaluate('openSession("review")');
  assert.equal(env.element('#session-content').inert, false, 'Opening a task releases the temporary navigation lock');
  assert.equal(env.element('#submit-session').disabled, false);
  return env;
}
async function eventually(check) {
  const end = Date.now() + 1500;
  while (!check() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(check(), 'Expected asynchronous recovery to complete');
}

test('lost draft ACK replays immutable A before saving newer local B', async () => {
  const env = await readyReview({ faults: { dropDraftAck: 1 } });
  try {
    env.evaluate('currentData = {selected:["a"],note:"A"}; changed();');
    await assert.rejects(env.evaluate('saveDraftNow(true)'), /acknowledgement lost/);
    env.evaluate('currentData = {selected:["b"],note:"B"}; changed();');
    await env.evaluate('saveDraftNow(true)');
    const writes = env.requests.filter(request => request.path.endsWith('/draft'));
    assert.deepEqual(writes.map(request => request.json.data.note), ['A', 'A', 'B']);
    assert.equal(writes[0].json.saveId, writes[1].json.saveId);
    assert.notEqual(writes[1].json.saveId, writes[2].json.saveId);
    assert.equal(writes[2].json.baseDraftVersion, 1);
    assert.equal(env.records.get('review').draft.data.note, 'B');
    assert.equal(env.evaluate('pendingSave'), null);
  } finally { env.dispose(); }
});

test('reload retains both unacknowledged request A and newer edits B', async () => {
  const first = await readyReview({ faults: { dropDraftAck: 1 } });
  let second;
  try {
    first.evaluate('currentData = {selected:["a"],note:"A"}; changed();');
    await assert.rejects(first.evaluate('saveDraftNow(true)'), /acknowledgement lost/);
    first.evaluate('currentData = {selected:["b"],note:"B after disconnect"}; changed();');
    await first.evaluate('persistWorking()');
    const envelope = await first.evaluate('draftCache.get("review:1")');
    assert.equal(envelope.request.body.data.note, 'A');
    assert.equal(envelope.data.note, 'B after disconnect');
    first.dispose();
    second = environment({ role: 'admin', backend: first.backend, storage: first.storage });
    await eventually(() => second.records.get('review').draft?.data.note === 'B after disconnect');
    const writes = second.requests.filter(request => request.path.endsWith('/draft'));
    assert.deepEqual(writes.map(request => request.json.data.note), ['A', 'B after disconnect']);
    assert.equal(writes[0].json.saveId, envelope.request.body.saveId);
    assert.equal(second.evaluate('state.current.draftVersion'), 2);
  } finally { first.dispose(); second?.dispose(); }
});

test('committed submit with lost ACK stays locked, survives reload and reconciles without a second submit', async () => {
  const first = await readyReview({ faults: { dropSubmitAck: 1 } });
  let second;
  try {
    first.evaluate('currentData = {selected:["a"],note:"immutable result"}; changed();');
    await first.evaluate('saveDraftNow(true)');
    await assert.rejects(first.evaluate('submitData(currentData)'), /acknowledgement lost/);
    const envelope = await first.evaluate('draftCache.get("review:1")');
    assert.equal(envelope.submission.body.data.note, 'immutable result');
    assert.equal(first.element('#session-content').inert, true);
    await assert.rejects(first.evaluate('submitData({selected:["b"],note:"changed"})'), /Wait before sending new content/);
    first.dispose();
    second = environment({ role: 'admin', backend: first.backend, storage: first.storage });
    await eventually(() => second.evaluate('state.current?.status') === 'completed' && second.evaluate('pendingDelivery') === null);
    assert.equal(second.requests.filter(request => request.path.endsWith('/submit')).length, 0);
    assert.equal(second.evaluate('currentData.note'), 'immutable result');
    assert.equal(await second.evaluate('draftCache.get("review:1")'), null);
  } finally { first.dispose(); second?.dispose(); }
});

test('uncommitted submit retries the exact same body and submission ID after recovery', async () => {
  const env = await readyReview({ faults: { failBeforeSubmit: 1 } });
  try {
    env.evaluate('currentData = {selected:["a"],note:"one intent"}; changed();');
    await env.evaluate('saveDraftNow(true)');
    await assert.rejects(env.evaluate('submitData(currentData)'), /Disconnected/);
    await env.evaluate('reconcileSubmission(true)');
    const submits = env.requests.filter(request => request.path.endsWith('/submit'));
    assert.equal(submits.length, 2);
    assert.deepEqual(submits[0].json, submits[1].json);
    assert.equal(env.records.get('review').status, 'completed');
  } finally { env.dispose(); }
});

test('local storage failure does not claim saved or send an unrecoverable draft', async () => {
  const env = await readyReview();
  try {
    env.localStorage.failing = true;
    env.evaluate('currentData = {selected:["a"],note:"unsaved"}; changed();');
    await env.evaluate('persistWorking()');
    await assert.rejects(env.evaluate('saveDraftNow(true)'), error => error.code === 'LOCAL_STORAGE');
    assert.equal(env.requests.filter(request => request.path.endsWith('/draft')).length, 0);
    assert.equal(env.element('#save-status').dataset.state, 'error');
    assert.match(env.element('#sync-label').textContent, /Unsaved/);
  } finally { env.dispose(); }
});

test('failed local preservation keeps the only copy through task switch, reload-latest and disconnect actions', async () => {
  const env = await readyReview();
  try {
    env.records.set('second', { ...reviewSession(), id: 'second', title: '另一个任务' });
    env.localStorage.failing = true;
    env.evaluate('currentData = {selected:["a"],note:"唯一的内存副本"}; changed();');
    await env.evaluate('persistWorking()');
    for (const action of ['openSession("second")', 'openSession("review", {force:true,remote:true})']) {
      await env.evaluate(action);
      assert.equal(env.evaluate('state.current.id'), 'review');
      assert.equal(env.evaluate('currentData.note'), '唯一的内存副本');
      assert.equal(env.evaluate('state.view'), 'session');
      assert.equal(env.element('#session-content').inert, false);
    }
    env.evaluate('showDeviceSettings()');
    await env.element('#forget-device').onclick();
    assert.equal(env.requests.filter(request => request.path === '/api/logout').length, 0);
    assert.equal(env.evaluate('state.current.id'), 'review');
    assert.equal(env.evaluate('currentData.note'), '唯一的内存副本');
    assert.equal(env.evaluate('token'), 'admin-test-secret');
    assert.equal(env.element('#dialog').open, false);
    assert.equal(env.element('created:button').textContent, 'Download draft');

    env.localStorage.failing = false;
    await env.evaluate('openSession("second")');
    assert.equal(env.evaluate('state.current.id'), 'second');
    assert.equal(env.records.get('review').draft.data.note, '唯一的内存副本');
  } finally { env.dispose(); }
});

test('authorization loss preserves unsaved memory and offers pairing without discarding it', async () => {
  const env = await readyReview();
  try {
    env.localStorage.failing = true;
    env.evaluate('currentData = {selected:["b"],note:"授权失效时的修改"}; changed();');
    await env.evaluate('unauthenticate()');
    assert.equal(env.evaluate('token'), '');
    assert.equal(env.evaluate('state.current.id'), 'review');
    assert.equal(env.evaluate('currentData.note'), '授权失效时的修改');
    assert.equal(env.element('#session-content').inert, false);
    assert.equal(env.element('created:button').textContent, 'Pair again');
    env.element('created:button').onclick();
    assert.match(env.element('#dialog').innerHTML, /Your work will stay on this page/);
  } finally { env.dispose(); }
});

test('direct submit saves a fresh custom snapshot before persisting its completion intent', async () => {
  const env = await readyReview();
  try {
    await env.evaluate('submitData({selected:["a"],note:"直接完成的新内容"})');
    const writes = env.requests.filter(request => /\/(draft|submit)$/.test(request.path));
    assert.deepEqual(writes.map(request => request.path.split('/').at(-1)), ['draft', 'submit']);
    assert.equal(writes[0].json.data.note, '直接完成的新内容');
    assert.equal(writes[1].json.baseDraftVersion, 1);
  } finally { env.dispose(); }
});

test('explicit volatile submission can complete an already server-saved task when browser storage is unavailable', async () => {
  const env = await readyReview();
  try {
    env.evaluate('currentData = {selected:["a"],note:"saved to computer"}; changed();');
    await env.evaluate('saveDraftNow(true)');
    env.localStorage.failing = true;
    await assert.rejects(env.evaluate('submitData(currentData)'), error => error.code === 'LOCAL_STORAGE');
    assert.equal(env.requests.filter(request => request.path.endsWith('/submit')).length, 0);
    await env.evaluate('submitData(currentData, {allowVolatile:true})');
    assert.equal(env.records.get('review').result.data.note, 'saved to computer');
    assert.equal(env.evaluate('state.current.status'), 'completed');
  } finally { env.dispose(); }
});

test('raw image upload keeps binary bytes, filename metadata and authentication', async () => {
  const env = await readyReview();
  try {
    await env.evaluate('api("/api/assets", {method:"POST",rawBody:new Blob([new Uint8Array([1,2,3])]),extraHeaders:{"Content-Type":"image/png","X-Asset-Name":encodeURIComponent("草图.png")}})');
    const upload = env.requests.find(request => request.path === '/api/assets');
    assert.equal(upload.body.size, 3);
    assert.equal(upload.headers['Content-Type'], 'image/png');
    assert.equal(decodeURIComponent(upload.headers['X-Asset-Name']), '草图.png');
    assert.equal(upload.headers.Authorization, 'Bearer admin-test-secret');
    assert.equal(upload.json, null);
  } finally { env.dispose(); }
});
