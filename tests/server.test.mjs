import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { startServer } from '../src/server.mjs';

const TEST_ROOT = fileURLToPath(new URL('../.test-data/', import.meta.url));
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6QmIAAAAASUVORK5CYII=';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function fixture(t) {
  await mkdir(TEST_ROOT, { recursive: true });
  const dataDir = await mkdtemp(join(TEST_ROOT, 'server-'));
  let app;
  t.after(async () => {
    if (app) await app.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  app = await startServer({ host: '127.0.0.1', port: 0, dataDir, quiet: true });
  const f = {
    get app() { return app; },
    dataDir,
    async restart() { await app.close(); app = await startServer({ host: '127.0.0.1', port: 0, dataDir, quiet: true }); },
    async request(path, options = {}) {
      const { token = app.adminToken, body, method = body === undefined ? 'GET' : 'POST', headers = {} } = options;
      const response = await fetch(app.url + path, {
        method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      });
      const contentType = response.headers.get('content-type') || '';
      const data = contentType.includes('application/json') ? await response.json() : await response.text();
      return { response, data, status: response.status };
    },
    async ok(path, options = {}) {
      const result = await this.request(path, options);
      assert.ok(result.status >= 200 && result.status < 300, `${path}: ${result.status} ${JSON.stringify(result.data)}`);
      return result.data;
    },
    async pair(name = 'QA iPad') {
      const status = await this.ok('/api/admin/status');
      return this.ok('/api/pair', { token: null, body: { code: status.pairing.code, name, capabilities: { pointerEvents: true, touch: true } } });
    }
  };
  return f;
}

async function rejection(f, path, options, expected) {
  const r = await f.request(path, options);
  assert.equal(r.status, expected, `${path}: ${JSON.stringify(r.data)}`);
  assert.equal(typeof r.data.error?.message, 'string');
  return r.data.error;
}

test('concurrent demo requests share pending tasks and the ride keeps its layout controls', async t => {
  const f = await fixture(t);
  const create = body => f.ok('/api/demo', { body });
  const [legacy, legacyRetry, ride, rideRetry] = await Promise.all([
    create({}), create({}), create({ sample: 'pelican-ride' }), create({ sample: 'pelican-ride' }),
  ]);
  const ids = result => result.sessions.map(session => session.id);
  assert.deepEqual(ids(legacy), ids(legacyRetry));
  assert.deepEqual(ids(ride), ids(rideRetry));
  assert.equal(legacy.sessions.length, 5);
  assert.equal(ride.sessions.length, 1);
  assert.deepEqual(ride.sessions[0].ui.toolbar.footer, ['zoom']);
  assert.match(ride.sessions[0].config.html, /data:image\/webp;base64/);
  assert.equal((await f.ok('/api/sessions')).sessions.length, 6);
});

test('authentication, pairing rotation, and device roles protect agent-only routes', async t => {
  const f = await fixture(t);
  assert.equal((await f.ok('/api/health', { token: null })).name, 'Side Input');
  await rejection(f, '/api/state', { token: null }, 401);
  await rejection(f, '/api/admin/status', { token: 'incorrect' }, 401);
  await rejection(f, `/api/state?token=${f.app.adminToken}`, { token: null }, 401);
  const before = await f.ok('/api/admin/status');
  const next = await f.ok('/api/admin/pairing', { body: {} });
  assert.equal(typeof next.code, 'string');
  assert.notEqual(next.code, before.pairing.code);
  assert.ok(Date.parse(next.expiresAt) > Date.now());
  await rejection(f, '/api/pair', { token: null, body: { code: before.pairing.code } }, 401);
  const device = await f.pair();
  const state = await f.ok('/api/state', { token: device.token });
  assert.equal(state.role, 'device');
  assert.equal(state.device.id, device.device.id);
  assert.ok(!JSON.stringify(state).includes(f.app.adminToken));
  assert.ok(!('pairing' in state));
  await rejection(f, '/api/admin/status', { token: device.token }, 403);
  await rejection(f, '/api/sessions', { token: device.token, body: { kind: 'sketch', title: 'Unauthorized' } }, 403);
  await rejection(f, '/api/assets', { token: device.token, body: { name: 'x.png', mime: 'image/png', data: PIXEL } }, 403);
  await f.ok(`/api/admin/devices/${device.device.id}`, { method: 'DELETE' });
  await rejection(f, '/api/state', { token: device.token }, 401);
});

test('foreign browser origins and rebinding hostnames cannot read or mutate local data', async t => {
  const f = await fixture(t);
  for (const origin of ['https://attacker.invalid', 'null']) {
    await rejection(f, '/api/state', { headers: { origin } }, 403);
    await rejection(f, '/api/sessions', { headers: { origin }, body: { kind: 'sketch', title: 'Injected' } }, 403);
    await rejection(f, '/api/pair', { token: null, headers: { origin }, body: { code: '123456' } }, 403);
  }
  const navigation = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
  const navigate = path => new Promise((resolve, reject) => {
    http.get(f.app.url + path, { headers: navigation }, res => {
      res.resume(); res.on('end', () => resolve(res.statusCode));
    }).on('error', reject);
  });
  assert.equal(await navigate('/'), 200);
  assert.equal(await navigate('/api/discovery'), 403);
  assert.equal((await f.ok('/api/state', { headers: { origin: f.app.url } })).role, 'admin');
  const response = await new Promise((resolve, reject) => {
    const req = http.get(f.app.url + '/api/state', { headers: { host: 'attacker.invalid', authorization: `Bearer ${f.app.adminToken}` } }, res => {
      res.resume(); res.on('end', () => resolve(res));
    });
    req.on('error', reject);
  });
  assert.equal(response.statusCode, 403);
});

test('discovery shows default open access and the admin can persist optional pairing protection', async t => {
  const f = await fixture(t);
  const discovery = () => f.ok('/api/discovery', { token: null });
  const setPairing = (required, token = f.app.adminToken) => ({ token, method: 'PATCH', body: { required } });
  const connect = () => ({ token: null, body: { capabilities: { maxTouchPoints: 5 } }, headers: { 'user-agent': 'Mozilla/5.0 (Macintosh)' } });
  const open = await discovery();
  assert.deepEqual(Object.keys(open.local).sort(), ['id', 'name', 'requiresCode', 'url']);
  assert.equal(open.local.url, f.app.url);
  assert.equal(open.local.requiresCode, false);
  assert.deepEqual(open.peers, []);
  const paired = await f.ok('/api/pair', connect());
  assert.equal(paired.device.name, 'iPad');
  await rejection(f, '/api/admin/pairing', setPairing(true, paired.token), 403);
  await rejection(f, '/api/admin/pairing', setPairing('true'), 400);
  assert.equal((await f.ok('/api/admin/pairing', setPairing(true))).required, true);
  assert.equal((await discovery()).local.requiresCode, true);
  assert.equal((await rejection(f, '/api/pair', connect(), 401)).code, 'PAIR_CODE_REQUIRED');
  assert.equal((await f.ok('/api/state', { token: paired.token })).role, 'device');
  await f.restart();
  assert.equal((await discovery()).local.requiresCode, true);
  assert.equal((await f.pair()).device.name, 'QA iPad');
  assert.equal((await f.ok('/api/admin/pairing', setPairing(false))).required, false);
  await f.restart();
  assert.equal((await discovery()).local.requiresCode, false);
  await f.ok('/api/pair', connect());
});

test('drafts survive title edits; content updates require explicit reset and invalidate stale input', async t => {
  const f = await fixture(t);
  const device = await f.pair();
  const session = await f.ok('/api/sessions', { body: { kind: 'sketch', title: '布局草图', config: { width: 1000, height: 600 } } });
  const data = { strokes: [{ id: 'stroke-1', tool: 'pen', color: '#2255cc', width: 3, points: [{ x: 25, y: 30, p: .2 }, { x: 100, y: 90, p: .8 }] }] };
  await f.ok(`/api/sessions/${session.id}/draft`, { token: device.token, method: 'PUT', body: { revision: 1, data } });
  const renamed = await f.ok(`/api/sessions/${session.id}`, { method: 'PATCH', body: { title: '布局草图 · 第一轮' } });
  assert.equal(renamed.revision, 1);
  assert.equal(renamed.draft.data.strokes.length, 1);
  const edit = { config: { width: 1000, height: 600, background: '#eff3f6' } };
  const existing = await rejection(f, `/api/sessions/${session.id}`, { method: 'PATCH', body: edit }, 409);
  assert.equal(existing.code, 'DRAFT_EXISTS');
  const updated = await f.ok(`/api/sessions/${session.id}`, { method: 'PATCH', body: { ...edit, resetDraft: true } });
  assert.equal(updated.revision, 2);
  assert.equal(updated.draft, null);
  const stale = await rejection(f, `/api/sessions/${session.id}/draft`, { token: device.token, method: 'PUT', body: { revision: 1, data } }, 409);
  assert.equal(stale.code, 'REVISION_MISMATCH');
  await rejection(f, `/api/sessions/${session.id}/submit`, { token: device.token, body: { revision: 1, submissionId: 'old', data } }, 409);
});

test('submissions are idempotent, wake bounded waits, and retain desktop notes after completion', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  const device = await f.pair();
  const session = await f.ok('/api/sessions', { body: { kind: 'choice', title: '选择布局', config: { options: [{ id: 'a', label: '方案 A' }, { id: 'b', label: '方案 B' }] } } });
  await f.ok(`/api/sessions/${session.id}/activate`, { body: {} });
  assert.equal((await f.ok('/api/state')).activeSessionId, session.id);
  const waiting = f.ok(`/api/sessions/${session.id}/result?wait=10`);
  await pause(30);
  const body = { revision: 1, submissionId: 'one-stable-id', data: { selected: ['b'], note: '这个更清楚' } };
  const submitted = await f.ok(`/api/sessions/${session.id}/submit`, { token: device.token, body });
  assert.equal(submitted.status, 'completed');
  const result = await waiting;
  assert.equal(result.status, 'completed');
  assert.deepEqual(result.result.data.selected, ['b']);
  const repeated = await f.ok(`/api/sessions/${session.id}/submit`, { token: device.token, body });
  assert.deepEqual(repeated.result, submitted.result);
  await rejection(f, `/api/sessions/${session.id}/submit`, { token: device.token, body: { ...body, submissionId: 'another-id' } }, 409);
  await rejection(f, `/api/sessions/${session.id}/draft`, { token: device.token, method: 'PUT', body: { revision: 1, data: body.data } }, 409);
  const note = { text: '把选中方案的标题再缩小一点。', eventId: 'desktop-note-1', clientTime: 12345 };
  await f.ok(`/api/sessions/${session.id}/notes`, { body: note });
  await f.ok(`/api/sessions/${session.id}/notes`, { body: note });
  const withNote = await f.ok(`/api/sessions/${session.id}/result`);
  assert.equal(withNote.notes.length, 1);
  assert.equal(withNote.notes[0].text, note.text);
});

test('workspace controls can change live while annotated fields and the existing draft remain durable', async t => {
  const f = await fixture(t);
  const device = await f.pair();
  const task = await f.ok('/api/sessions', { body: { kind: 'custom', title: '校阅', config: { html: '<main>样稿</main>' } } });
  const base = `/api/sessions/${task.id}`;
  const draft = { position: { x: 2, y: 6 } };
  await f.ok(`${base}/draft`, { method: 'PUT', token: device.token, body: { revision: 1, data: draft } });
  const ui = {
    rename: false, send: false,
    toolbar: { primary: [{ id: 'preview', label: '预览' }], more: [], footer: ['zoom', { id: 'measure', label: '测量' }], header: [{ id: 'jump', label: '跳转' }] },
    panel: { title: '校阅备注', fields: [{ id: 'approved', type: 'toggle', label: '通过' }], actions: [] },
  };
  await rejection(f, base, { method: 'PATCH', token: device.token, body: { ui } }, 403);
  const update = await f.ok(base, { method: 'PATCH', body: { ui } });
  assert.equal(update.revision, 1);
  assert.equal(update.uiVersion, 1);
  assert.equal(update.draftVersion, 1);
  assert.deepEqual(update.draft.data, draft);
  assert.deepEqual(update.ui.toolbar, ui.toolbar);
  await rejection(f, base, { method: 'PATCH', body: { ui: { toolbar: { primary: ['zoom'], header: ['zoom'] } } } }, 400);
  await rejection(f, base, { method: 'PATCH', body: { ui: { toolbar: { primary: ['zoom'], footer: ['zoom'] } } } }, 400);
  const { sessions: [summary] } = await f.ok('/api/state', { token: device.token });
  assert.equal(summary.uiVersion, 1);
  assert.equal(summary.ui, undefined);

  const input = { revision: 1, values: { approved: true }, eventId: 'qa-workspace-note' };
  await rejection(f, `${base}/notes`, { token: device.token, body: { ...input, values: { approved: 'yes' } } }, 400);
  const note = await f.ok(`${base}/notes`, { token: device.token, body: input });
  assert.deepEqual(note.data.values, { approved: true });
  assert.deepEqual(note.fieldLabels, { approved: '通过' });
  assert.deepEqual(await f.ok(`${base}/notes`, { token: device.token, body: input }), note);
  assert.equal((await f.ok(`${base}/events`)).events[0].type, 'note');

  await f.ok(base, { method: 'PATCH', body: { ui: {} } });
  await f.restart();
  const restored = await f.ok(base);
  assert.equal(restored.uiVersion, 2);
  assert.equal(restored.ui, undefined);
  assert.deepEqual(restored.draft.data, draft);
  assert.deepEqual((await f.ok(`${base}/result`)).notes, [note]);
  assert.deepEqual(await f.ok(`${base}/notes`, { token: device.token, body: input }), note);
});

test('deleting a note respects ownership, persists and prevents a replay from restoring it', async t => {
  const f = await fixture(t);
  const author = await f.pair('Author'), other = await f.pair('Other');
  const task = await f.ok('/api/sessions', { body: {
    kind: 'choice', title: '校阅', config: { options: [{ id: 'a', label: 'A' }] },
    ui: { panel: { fields: [{ id: 'focus', type: 'text', label: '调整重点' }] } },
  } });
  const base = `/api/sessions/${task.id}`, notes = `${base}/notes`;
  const input = { revision: 1, values: { focus: '临时备注' }, eventId: 'workbench-note' };
  const added = await f.ok(notes, { token: author.token, body: input });
  const cleanup = { method: 'DELETE', token: author.token };
  const target = `${notes}/${added.id}`;
  await rejection(f, target, { ...cleanup, token: null }, 401);
  await rejection(f, target, { ...cleanup, token: other.token }, 403);
  const removed = await f.ok(target, cleanup);
  assert.deepEqual(removed, { noteId: added.id, notesVersion: added.id + 1 });
  assert.deepEqual(await f.ok(target, cleanup), removed);
  const replacement = await f.ok(notes, { token: other.token, body: { text: '保留这条' } });
  const { sessions: [summary] } = await f.ok('/api/state', { token: author.token });
  assert.equal(summary.noteCount, 1);
  assert.equal(summary.notesVersion, replacement.id);
  const { events } = await f.ok(`${base}/events`);
  assert.deepEqual(events.filter(event => event.type === 'note.deleted').map(event => event.data), [{ noteId: added.id }]);
  await f.restart();
  await rejection(f, notes, { token: author.token, body: input }, 410);
  assert.deepEqual((await f.ok(`${base}/result`)).notes, [replacement]);
  await f.ok(`${notes}/${replacement.id}`, { method: 'DELETE' });
  assert.deepEqual((await f.ok(`${base}/result`)).notes, []);
});

test('notes accept text on plain HTTP and reject file fields and former media routes', async t => {
  const f = await fixture(t), device = await f.pair();
  const task = await f.ok('/api/sessions', { body: { kind: 'sketch', title: 'Review', config: { width: 500, height: 500 } } });
  const notes = '/api/sessions/' + task.id + '/notes';
  const input = { text: 'Keep this margin.', revision: task.revision, eventId: 'text-note' };
  const token = device.token;
  await rejection(f, notes, { token, body: { ...input, audio: { data: 'AA==' } } }, 400);
  await rejection(f, notes, { token, body: { ...input, attachment: 'x'.repeat(256 * 1024) } }, 413);
  const note = await f.ok(notes, { token, body: input });
  assert.equal(note.text, input.text);
  assert.equal((await f.request(notes + '/' + note.id + '/audio', { token })).status, 404);
  assert.equal((await f.request('/side-input-recording.mobileconfig', { token: null })).status, 404);
  const shell = await f.request('/', { token: null });
  assert.match(shell.response.headers.get('permissions-policy'), /microphone=\(\)/);
});

test('control event retries do not duplicate actions, and typed feedback is validated', async t => {
  const f = await fixture(t);
  const device = await f.pair();
  const session = await f.ok('/api/sessions', { body: { kind: 'controls', title: '模拟控制', config: { fields: [
    { id: 'speed', type: 'range', label: '速度', min: 0, max: 10, value: 1, step: .1 },
    { id: 'running', type: 'toggle', label: '运行', value: true },
    { id: 'reset', type: 'button', label: '重置' }
  ] } } });
  const event = { revision: 1, type: 'control.change', eventId: 'change-1', data: { id: 'speed', value: 4, values: { speed: 4, running: true } }, clientTime: 1000 };
  const first = await f.ok(`/api/sessions/${session.id}/events`, { token: device.token, body: event });
  const again = await f.ok(`/api/sessions/${session.id}/events`, { token: device.token, body: event });
  assert.equal(again.id, first.id);
  await f.ok(`/api/sessions/${session.id}/events`, { token: device.token, body: { revision: 1, type: 'control.action', eventId: 'button-1', data: { id: 'reset' } } });
  const page = await f.ok(`/api/sessions/${session.id}/events?after=0&limit=1`);
  assert.equal(page.events.length, 1);
  const next = await f.ok(`/api/sessions/${session.id}/events?after=${page.nextCursor}`);
  assert.equal(next.events.length, 1);
  assert.equal(next.events[0].type, 'control.action');
  await rejection(f, `/api/sessions/${session.id}/events`, { token: device.token, body: { ...event, eventId: 'invalid', data: { id: 'speed', value: 99 } } }, 400);
  await rejection(f, `/api/sessions/${session.id}/submit`, { token: device.token, body: { revision: 1, submissionId: 'bad', data: { values: { speed: 99, running: true } } } }, 400);
  await rejection(f, `/api/sessions/${session.id}/submit`, { token: device.token, body: { revision: 1, submissionId: 'bad', data: { values: { speed: 4, running: 'yes' } } } }, 400);
  const good = await f.ok(`/api/sessions/${session.id}/submit`, { token: device.token, body: { revision: 1, submissionId: 'good', data: { values: { speed: 4, running: false } } } });
  assert.deepEqual(good.result.data.values, { speed: 4, running: false });
});

test('assets are authenticated, active formats are refused, and persisted results export after restart', async t => {
  const f = await fixture(t);
  const device = await f.pair();
  const asset = await f.ok('/api/assets', { body: { name: 'reference.png', mime: 'image/png', data: PIXEL } });
  assert.match(asset.url, /^\/api\/assets\//);
  await rejection(f, asset.url, { token: null }, 401);
  const image = await fetch(f.app.url + asset.url, { headers: { authorization: `Bearer ${device.token}` } });
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), Buffer.from(PIXEL, 'base64'));
  const svg = await f.request('/api/assets', { body: { name: 'x.svg', mime: 'image/svg+xml', data: Buffer.from('<svg/>').toString('base64') } });
  assert.ok([400, 415].includes(svg.status));
  const fakePng = await f.request('/api/assets', { body: { name: 'x.png', mime: 'image/png', data: Buffer.from('<script/>').toString('base64') } });
  assert.ok([400, 415].includes(fakePng.status));
  const session = await f.ok('/api/sessions', { body: { kind: 'annotate', title: '图像批注', config: { image: asset.url, width: 800, height: 600 } } });
  await f.ok(`/api/sessions/${session.id}/submit`, { token: device.token, body: { revision: 1, submissionId: 'persist-1', data: { strokes: [] }, preview: `data:image/png;base64,${PIXEL}` } });
  const token = f.app.adminToken;
  await f.restart();
  assert.equal(f.app.adminToken, token);
  assert.equal((await f.ok('/api/state', { token: device.token })).role, 'device');
  const result = await f.ok(`/api/sessions/${session.id}/result`);
  assert.equal(result.status, 'completed');
  assert.equal(result.result.submissionId, 'persist-1');
  assert.ok(result.result.previewUrl);
  const exported = await f.ok(`/api/sessions/${session.id}/export`, { body: {} });
  assert.ok(exported.files.some(p => p.endsWith('.json')));
  assert.ok(exported.files.some(p => p.endsWith('.png')));
  for (const path of exported.files) {
    assert.ok(!relative(f.dataDir, path).startsWith('..'));
    assert.ok((await readFile(path)).length > 0);
  }
  await rejection(f, `/api/sessions/${session.id}/export`, { token: device.token, body: {} }, 403);
});

test('parallel submissions cannot overwrite a completed result', async t => {
  const f = await fixture(t);
  const device = await f.pair();
  const session = await f.ok('/api/sessions', { body: { kind: 'custom', title: '自由输入', config: { html: '<p>Example</p>' } } });
  const outcomes = await Promise.all(['first', 'second'].map(submissionId => f.request(`/api/sessions/${session.id}/submit`, { token: device.token, body: { revision: 1, submissionId, data: { submittedBy: submissionId } } })));
  assert.deepEqual(outcomes.map(x => x.status).sort(), [200, 409]);
  const accepted = outcomes.find(x => x.status === 200).data;
  const final = await f.ok(`/api/sessions/${session.id}/result`);
  assert.equal(final.result.submissionId, accepted.result.submissionId);
  assert.equal(final.result.data.submittedBy, accepted.result.submissionId);
});

test('malformed configurations return validation errors and URL paths cannot reach project data', async t => {
  const f = await fixture(t);
  const invalid = await f.request('/api/sessions', { body: { kind: 'choice', title: 'Malformed', config: { options: { injected: true } } } });
  assert.equal(invalid.status, 400);
  assert.equal(typeof invalid.data.error?.message, 'string');
  const reserved = JSON.parse('{"kind":"custom","title":"Invalid metadata","config":{"html":"<p>App</p>"},"metadata":{"__proto__":{"admin":true}}}');
  await rejection(f, '/api/sessions', { body: reserved }, 400);
  assert.equal((await f.ok('/api/sessions')).sessions.length, 0);
  for (const path of ['/..%2Fsrc%2Fconfig.mjs', '/..%2Fpackage.json', '/api/assets/a_xxxxxx%2F..%2Fconfig.json']) {
    const response = await f.request(path);
    assert.equal(response.status, 404, path);
    assert.ok(!JSON.stringify(response.data).includes(f.app.adminToken));
  }
});

test('custom live state updates preserve input revisions and drafts, with agent-only writes', async t => {
  const f = await fixture(t);
  const device = await f.pair();
  const session = await f.ok('/api/sessions', { body: {
    kind: 'custom', title: '实时模拟',
    config: { html: '<p>Live simulation</p>', initialState: { step: 0, running: false } }
  } });
  const data = { targets: [{ x: .25, y: .7 }], note: '保留我的目标位置' };
  await f.ok(`/api/sessions/${session.id}/draft`, { token: device.token, method: 'PUT', body: { revision: 1, data } });
  const before = await f.ok(`/api/sessions/${session.id}/state`, { token: device.token });
  assert.deepEqual(before, { state: { step: 0, running: false }, stateVersion: 0 });
  await rejection(f, `/api/sessions/${session.id}/state`, { token: device.token, body: { state: { step: 99 } } }, 403);
  const update = await f.ok(`/api/sessions/${session.id}/state`, { body: { state: { step: 12, running: true } } });
  assert.deepEqual(update, { state: { step: 12, running: true }, stateVersion: 1 });
  assert.deepEqual(await f.ok(`/api/sessions/${session.id}/state`, { token: device.token }), update);
  const current = await f.ok(`/api/sessions/${session.id}`, { token: device.token });
  assert.equal(current.revision, 1);
  assert.deepEqual(current.draft.data, data);
  assert.deepEqual(current.config.initialState, update.state);
  // A live update is not a replacement of the interaction itself: input using
  // the original revision must remain valid.
  await f.ok(`/api/sessions/${session.id}/submit`, { token: device.token, body: { revision: 1, submissionId: 'live-state-result', data } });
  const closed = await rejection(f, `/api/sessions/${session.id}/state`, { body: { state: { step: 13 } } }, 409);
  assert.equal(closed.code, 'SESSION_CLOSED');
  assert.deepEqual(await f.ok(`/api/sessions/${session.id}/state`), update);
});

test('the ride example opens as one self-contained custom workspace', async t => {
  const f = await fixture(t);
  const request = { body: { sample: 'pelican-ride' } };
  const first = await f.ok('/api/demo', request);
  assert.equal(first.sessions.length, 1);
  const [session] = first.sessions;
  assert.equal(session.kind, 'custom');
  assert.match(session.config.html, /src="data:image\/webp;base64,/);
  assert.match(session.config.html, /SideInput/);
  assert.doesNotMatch(session.config.html, /<(?:link|script)[^>]*(?:href="styles\.css"|src="ride\.js")/);
  assert.equal((await f.ok('/api/state')).activeSessionId, session.id);
  assert.equal((await f.ok('/api/demo', request)).sessions[0].id, session.id);
  await f.ok(`/api/sessions/${session.id}/state`, { body: { state: { screen: 'route', stop: 'bay' } } });
  const updated = await f.ok(`/api/sessions/${session.id}`);
  assert.equal(updated.revision, session.revision);
  assert.equal(updated.config.html, session.config.html);
  assert.deepEqual(updated.config.initialState, { screen: 'route', stop: 'bay' });
});

test('a paired device can rename tasks and their deliverables without changing the draft', async t => {
  const f = await fixture(t);
  const { token } = await f.pair();
  const task = await f.ok('/api/sessions', { body: {
    kind: 'choice', title: '临时任务', outputName: '  初稿  ',
    config: { options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] },
  } });
  assert.equal(task.outputName, '初稿');
  const path = `/api/sessions/${task.id}`;
  const feedback = { selected: ['a'], note: '保留这份草稿' };
  const draft = await f.ok(`${path}/draft`, { token, method: 'PUT', body: { revision: task.revision, data: feedback } });
  await rejection(f, `${path}/names`, { token: null, method: 'PATCH', body: { title: '未配对' } }, 401);
  await rejection(f, `${path}/names`, { token, method: 'PATCH', body: { status: 'cancelled' } }, 400);
  await rejection(f, path, { token, method: 'PATCH', body: { status: 'cancelled' } }, 403);
  const names = await f.ok(`${path}/names`, { token, method: 'PATCH', body: { title: ' 新任务名 ', outputName: '出品定稿' } });
  assert.deepEqual(names, { id: task.id, title: '新任务名', outputName: '出品定稿' });
  const renamed = await f.ok(path, { token });
  assert.equal(renamed.revision, task.revision);
  assert.equal(renamed.draftVersion, draft.draftVersion);
  assert.deepEqual(renamed.draft.data, feedback);

  const body = { revision: task.revision, baseDraftVersion: draft.draftVersion, submissionId: 'named-result', data: feedback };
  const accepted = await f.ok(`${path}/submit`, { token, body });
  assert.equal(accepted.result.outputName, '出品定稿');
  await rejection(f, `${path}/names`, { token, method: 'PATCH', body: { outputName: '提交之后的名字' } }, 409);
  await f.restart();
  assert.deepEqual((await f.ok(`${path}/result`)).result, accepted.result);
  assert.deepEqual((await f.ok(`${path}/submit`, { token, body })).result, accepted.result);

  const another = await f.ok('/api/sessions', { body: { kind: 'sketch', title: '默认名字', outputName: '会清空的名字' } });
  await f.ok(`/api/sessions/${another.id}/names`, { token, method: 'PATCH', body: { outputName: '' } });
  const unnamed = await f.ok(`/api/sessions/${another.id}/submit`, { token, body: { revision: 1, submissionId: 'default-result-name', data: { strokes: [] } } });
  assert.equal(unnamed.result.outputName, '默认名字');
});
