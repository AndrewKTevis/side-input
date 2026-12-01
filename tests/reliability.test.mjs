import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../src/server.mjs';
import { Store } from '../src/store.mjs';

const ROOT = fileURLToPath(new URL('../.test-data/', import.meta.url));
const stroke = (id = 'stroke-1') => ({ id, tool: 'pen', color: '#345678', width: 4, pressure: true, points: [{ x: 20, y: 40, p: .3, tiltX: 4, tiltY: 2, t: 100 }, { x: 80, y: 70, p: .7, tiltX: 9, tiltY: 3, t: 120 }] });

async function directory(t) {
  await mkdir(ROOT, { recursive: true });
  const path = await mkdtemp(join(ROOT, 'reliability-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

async function service(t) {
  const dataDir = await directory(t);
  let app = await startServer({ host: '127.0.0.1', port: 0, dataDir, quiet: true });
  t.after(async () => { await app.close(); });
  async function request(path, { body, method = body === undefined ? 'GET' : 'POST', token = app.adminToken } = {}) {
    const response = await fetch(app.url + path, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  }
  async function ok(path, options) {
    const result = await request(path, options);
    assert.ok(result.status >= 200 && result.status < 300, `${path}: ${JSON.stringify(result)}`);
    return result.data;
  }
  return { dataDir, request, ok, get app() { return app; }, async restart() { await app.close(); app = await startServer({ host: '127.0.0.1', port: 0, dataDir, quiet: true }); } };
}

test('malformed nested controls and strokes are rejected without poisoning the task', async t => {
  const f = await service(t);
  const badOptions = await f.request('/api/sessions', { body: { kind: 'controls', title: 'Invalid select', config: { fields: [{ id: 'mode', type: 'select', label: 'Mode', options: [null] }] } } });
  assert.equal(badOptions.status, 400);
  assert.equal(typeof badOptions.data.error?.message, 'string');
  const session = await f.ok('/api/sessions', { body: { kind: 'sketch', title: 'Still usable' } });
  const missingPoints = stroke(); delete missingPoints.points;
  const invalid = [
    { strokes: [{ ...stroke(), points: [null] }] },
    { strokes: [missingPoints] },
    { strokes: [{ ...stroke(), points: [] }] },
    { strokes: [stroke('duplicate'), stroke('duplicate')] },
  ];
  for (const data of invalid) {
    const result = await f.request(`/api/sessions/${session.id}/draft`, { method: 'PUT', body: { revision: 1, baseDraftVersion: 0, data } });
    assert.equal(result.status, 400, JSON.stringify(result));
    assert.equal(typeof result.data.error?.message, 'string');
  }
  const unchanged = await f.ok(`/api/sessions/${session.id}`);
  assert.equal(unchanged.draft, null); assert.equal(unchanged.draftVersion, 0);
  await f.ok(`/api/sessions/${session.id}/draft`, { method: 'PUT', body: { revision: 1, baseDraftVersion: 0, data: { strokes: [stroke()] } } });
  assert.equal((await f.ok(`/api/sessions/${session.id}`)).draftVersion, 1);
});

test('stable retry IDs replay matching intent and reject conflicting reuse for all mutation types', async t => {
  const f = await service(t);
  const creation = { kind: 'custom', title: 'Retry-safe app', requestId: 'create-one', config: { html: '<p>App</p>', initialState: { b: 2, a: 1 } } };
  const session = await f.ok('/api/sessions', { body: creation });
  // Reordering JSON keys is not a different action. Editing the task later must
  // not alter the identity of its original creation request.
  await f.ok(`/api/sessions/${session.id}`, { method: 'PATCH', body: { title: 'Renamed after creation' } });
  const retry = await f.ok('/api/sessions', { body: { ...creation, config: { initialState: { a: 1, b: 2 }, html: '<p>App</p>' } } });
  assert.equal(retry.id, session.id);
  assert.equal((await f.request('/api/sessions', { body: { ...creation, title: 'Another intended task' } })).status, 409);

  const event = { revision: 1, type: 'object.move', eventId: 'move-one', clientTime: 1000, data: { x: .4, y: .7 } };
  const firstEvent = await f.ok(`/api/sessions/${session.id}/events`, { body: event });
  const replayEvent = await f.ok(`/api/sessions/${session.id}/events`, { body: { ...event, clientTime: 2000, data: { y: .7, x: .4 } } });
  assert.equal(replayEvent.id, firstEvent.id);
  assert.equal((await f.request(`/api/sessions/${session.id}/events`, { body: { ...event, data: { x: .8, y: .7 } } })).status, 409);
  const firstNote = await f.ok(`/api/sessions/${session.id}/notes`, { body: { eventId: 'note-one', text: '移动到这个位置。', clientTime: 10 } });
  const replayNote = await f.ok(`/api/sessions/${session.id}/notes`, { body: { eventId: 'note-one', text: '移动到这个位置。', clientTime: 20 } });
  assert.equal(replayNote.id, firstNote.id);
  assert.equal((await f.request(`/api/sessions/${session.id}/notes`, { body: { eventId: 'note-one', text: '这是另一条说明。' } })).status, 409);

  const submission = { revision: 1, submissionId: 'submit-one', data: { x: .4, y: .7 } };
  const completed = await f.ok(`/api/sessions/${session.id}/submit`, { body: submission });
  const replaySubmission = await f.ok(`/api/sessions/${session.id}/submit`, { body: { ...submission, data: { y: .7, x: .4 } } });
  assert.equal(replaySubmission.result.submittedAt, completed.result.submittedAt);
  assert.equal((await f.request(`/api/sessions/${session.id}/submit`, { body: { ...submission, data: { x: .8, y: .7 } } })).status, 409);
  assert.deepEqual((await f.ok(`/api/sessions/${session.id}/result`)).result.data, { x: .4, y: .7 });
});

test('lost draft acknowledgements replay across restart without overwriting a newer saved draft', async t => {
  const f = await service(t);
  const status = await f.ok('/api/admin/status');
  const device = await f.ok('/api/pair', { token: null, body: { code: status.pairing.code, name: 'Reconnect tablet' } });
  const session = await f.ok('/api/sessions', { body: { kind: 'custom', title: 'Reconnect interaction', config: { html: '<p>App</p>', initialState: null } } });
  assert.equal(session.config.initialState, null);
  await f.ok(`/api/sessions/${session.id}/state`, { body: { state: { phase: 'preview' } } });
  await f.ok(`/api/sessions/${session.id}/state`, { body: { state: null } });
  const first = { revision: 1, baseDraftVersion: 0, saveId: 'save-A', data: { points: [{ x: 1, y: 2 }] } };
  const second = { revision: 1, baseDraftVersion: 1, saveId: 'save-B', data: { points: [{ x: 1, y: 2 }, { x: 3, y: 4 }] } };
  const accepted = await f.ok(`/api/sessions/${session.id}/draft`, { method: 'PUT', token: device.token, body: first });
  assert.equal(accepted.draftVersion, 1);
  await f.restart();
  assert.deepEqual(await f.ok(`/api/sessions/${session.id}/state`), { state: null, stateVersion: 2 });
  const replay = await f.ok(`/api/sessions/${session.id}/draft`, { method: 'PUT', token: device.token, body: first });
  assert.equal(replay.draftVersion, 1); assert.equal(replay.savedAt, accepted.savedAt);
  assert.equal((await f.ok(`/api/sessions/${session.id}/draft`, { method: 'PUT', token: device.token, body: second })).draftVersion, 2);
  const oldReplay = await f.ok(`/api/sessions/${session.id}/draft`, { method: 'PUT', token: device.token, body: first });
  assert.equal(oldReplay.draftVersion, 1);
  const current = await f.ok(`/api/sessions/${session.id}`);
  assert.equal(current.draftVersion, 2); assert.deepEqual(current.draft.data, second.data);
  const conflict = await f.request(`/api/sessions/${session.id}/draft`, { method: 'PUT', token: device.token, body: { ...first, data: { points: [] } } });
  assert.equal(conflict.status, 409);
  const submit = { revision: 1, baseDraftVersion: 2, submissionId: 'final-after-reconnect', data: second.data };
  const completed = await f.ok(`/api/sessions/${session.id}/submit`, { token: device.token, body: submit });
  await f.restart();
  const retried = await f.ok(`/api/sessions/${session.id}/submit`, { token: device.token, body: submit });
  assert.deepEqual(retried.result, completed.result);
});

test('failed durable draft write leaves memory unchanged, cleans temporary files, and can recover', async t => {
  const dataDir = await directory(t);
  const store = await new Store(dataDir).init();
  const session = await store.create({ kind: 'custom', title: 'Write failure', config: { html: '<p>App</p>' } });
  await store.draft(session.id, { revision: 1, baseDraftVersion: 0, saveId: 'initial', data: { value: 'safe' } }, 'tablet');
  const original = store.get(session.id);
  const destination = join(dataDir, 'sessions', `${session.id}.json`);
  const backup = `${destination}.preserved`;
  const before = await readFile(destination, 'utf8');
  await rename(destination, backup);
  await mkdir(destination);
  const update = { revision: 1, baseDraftVersion: 1, saveId: 'retry-after-disk-error', data: { value: 'new' } };
  await assert.rejects(store.draft(session.id, update, 'tablet'));
  assert.deepEqual(store.get(session.id), original);
  assert.equal(await readFile(backup, 'utf8'), before);
  assert.deepEqual((await readdir(join(dataDir, 'sessions'))).filter(name => name.endsWith('.tmp')), []);
  await rm(destination, { recursive: true }); await rename(backup, destination);
  assert.equal((await store.draft(session.id, update, 'tablet')).draftVersion, 2);
  assert.equal(store.get(session.id).draft.data.value, 'new');
  const restarted = await new Store(dataDir).init();
  assert.equal(restarted.get(session.id).draft.data.value, 'new');
});

test('parseable but structurally corrupt session files fail loading without being rewritten', async t => {
  const dataDir = await directory(t);
  const store = await new Store(dataDir).init();
  const session = await store.create({ kind: 'sketch', title: 'Stored original' });
  const file = join(dataDir, 'sessions', `${session.id}.json`);
  const corrupted = { ...JSON.parse(await readFile(file, 'utf8')), notes: null };
  const bytes = JSON.stringify(corrupted);
  await writeFile(file, bytes);
  await assert.rejects(new Store(dataDir).init());
  assert.equal(await readFile(file, 'utf8'), bytes);
});

test('genuine 0.1 storage loads paired devices, drafts, results and events without rewriting user files', async t => {
  const dataDir = await directory(t);
  await cp(fileURLToPath(new URL('./fixtures/v0.1-storage/', import.meta.url)), dataDir, { recursive: true });
  const paths = ['state.json', ...(await readdir(join(dataDir, 'sessions'))).map(name => `sessions/${name}`)];
  const originals = new Map(await Promise.all(paths.map(async path => [path, await readFile(join(dataDir, path), 'utf8')])));
  for (let restart = 0; restart < 2; restart++) {
    const store = await new Store(dataDir).init();
    const device = store.deviceForToken('synthetic-upgrade-fixture-no-real-credential');
    assert.equal(device.name, 'Synthetic v0.1 iPad');
    const sessions = store.summaries();
    assert.equal(sessions.length, 3);
    const draft = store.get(sessions.find(session => session.title === 'Legacy open draft').id);
    assert.equal(draft.status, 'open'); assert.equal(draft.draftVersion, 1);
    assert.equal(draft.draft.deviceId, device.id);
    assert.equal(draft.draft.data.strokes[0].points[1].p, .8);
    assert.equal(store.meta.activeSessionId, draft.id);
    const completed = store.get(sessions.find(session => session.title === 'Legacy completed drawing').id);
    assert.equal(completed.status, 'completed');
    assert.equal(completed.result.submissionId, 'legacy-submit');
    assert.equal(completed.result.data.strokes[0].points[0].tiltX, 10);
    assert.equal(completed.notes[0].text, 'Synthetic upgrade verification note.');
    const controls = sessions.find(session => session.title === 'Legacy control events');
    const events = store.events(controls.id, 0, 100);
    assert.deepEqual(events.events.map(event => event.type), ['control.change', 'control.action']);
    assert.equal(events.events[0].data.value, 2.5); assert.equal(events.nextCursor, 2);
    for (const [path, bytes] of originals) assert.equal(await readFile(join(dataDir, path), 'utf8'), bytes, `Read-only upgrade changed ${path}`);
  }
});
