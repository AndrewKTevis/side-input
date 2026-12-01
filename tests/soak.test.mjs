import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.mjs';
import { startServer } from '../src/server.mjs';
import { SideInputClient } from '../src/client.mjs';

const ROOT = fileURLToPath(new URL('../.test-data/', import.meta.url));
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

async function temporary(t) {
  await mkdir(ROOT, { recursive: true });
  const path = await mkdtemp(join(ROOT, 'soak-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

test('sustained control input retains a bounded log and recognizes retries beyond log eviction', { timeout: 20000 }, async t => {
  const dataDir = await temporary(t);
  const store = await new Store(dataDir).init();
  const session = await store.create({ kind: 'controls', title: 'Sustained controls', config: { fields: [{ id: 'gain', label: 'Gain', type: 'range', min: 0, max: 100, step: 1, value: 0 }, { id: 'step', label: 'Step', type: 'button' }] } });
  const events = Array.from({ length: 700 }, (_, index) => ({ revision: 1, type: index % 10 === 0 ? 'control.action' : 'control.change', eventId: `control-${index}`, clientTime: index,
    data: index % 10 === 0 ? { id: 'step' } : { id: 'gain', value: index % 101, values: { gain: index % 101 } } }));
  let first;
  for (let offset = 0; offset < events.length; offset += 20) {
    const accepted = await Promise.all(events.slice(offset, offset + 20).map(event => store.event(session.id, event, 'tablet')));
    first ??= accepted[0];
  }
  await store.flush();
  const page = store.events(session.id, 0, 200);
  assert.equal(page.truncated, true);
  assert.equal(page.latestCursor, 700);
  assert.equal(page.events[0].id, 700 - 512 + 1);
  let cursor = 0, records = [];
  for (;;) {
    const part = store.events(session.id, cursor, 100);
    records.push(...part.events); cursor = part.nextCursor;
    if (!part.events.length) break;
  }
  assert.equal(records.length, 512);
  assert.equal(new Set(records.map(event => event.id)).size, records.length);
  assert.equal(records.at(-1).id, 700);
  const replay = await store.event(session.id, { ...events[0], clientTime: 9999 }, 'tablet');
  assert.equal(replay.id, first.id);
  assert.equal(store.events(session.id, 0, 1).latestCursor, 700);
  await assert.rejects(store.event(session.id, { ...events[0], type: 'control.change', data: { id: 'gain', value: 5 } }, 'tablet'), error => error.status === 409);
  const restarted = await new Store(dataDir).init();
  assert.equal((await restarted.event(session.id, events[0], 'tablet')).id, first.id);
  assert.equal(restarted.events(session.id, 0, 1).latestCursor, 700);
  // Small semantic inputs must not grow into an unbounded recording. This bound
  // allows future receipt metadata without coupling to its private field names.
  assert.ok((await readFile(join(dataDir, 'sessions', `${session.id}.json`))).length < 2 * 1024 * 1024);
});

test('repeated stream reconnects and cancelled result waits release their server resources', { timeout: 15000 }, async t => {
  const dataDir = await temporary(t);
  const app = await startServer({ host: '127.0.0.1', port: 0, dataDir, quiet: true });
  t.after(() => app.close());
  const headers = { authorization: `Bearer ${app.adminToken}` };
  async function status() { return (await fetch(app.url + '/api/admin/status', { headers })).json(); }
  const created = await fetch(app.url + '/api/sessions', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'sketch', title: 'Wait cleanup' }) });
  assert.equal(created.status, 201);
  const session = await created.json();
  const listeners = app.store.listenerCount('change');
  async function settled(check, label) {
    for (let count = 0; count < 50; count++) { if (await check()) return; await delay(5); }
    assert.fail(label);
  }
  for (let cycle = 0; cycle < 24; cycle++) {
    const controller = new AbortController();
    const response = await fetch(app.url + '/api/events', { headers, signal: controller.signal });
    assert.equal(response.status, 200);
    const reader = response.body.getReader();
    assert.ok((await reader.read()).value.byteLength > 0);
    controller.abort();
    await reader.cancel().catch(() => {});
    await settled(async () => (await status()).connections.length === 0, 'SSE connection did not close');
    const waiting = new AbortController();
    const result = fetch(app.url + `/api/sessions/${session.id}/result?wait=25`, { headers, signal: waiting.signal });
    const aborted = assert.rejects(result, error => error.name === 'AbortError');
    await settled(() => app.store.listenerCount('change') === listeners + 1, 'Result wait was not registered');
    waiting.abort(); await aborted;
    await settled(() => app.store.listenerCount('change') === listeners, 'Result wait listener leaked');
  }
  assert.equal((await status()).connections.length, 0);
  assert.equal(app.store.listenerCount('change'), listeners);
  const final = await fetch(app.url + `/api/sessions/${session.id}/result?wait=0`, { headers });
  assert.equal(final.status, 200); assert.equal((await final.json()).status, 'open');
});

test('cancelling an idle SDK event subscription releases its HTTP connection', { timeout: 5000 }, async t => {
  const dataDir = await temporary(t);
  const app = await startServer({ host: '127.0.0.1', port: 0, dataDir, quiet: true });
  t.after(() => app.close());
  const pad = new SideInputClient({ url: app.url, token: app.adminToken, dataDir });
  const controller = new AbortController();
  const stream = pad.changes({ signal: controller.signal });
  assert.equal((await stream.next()).value.type, 'sync');
  const aborted = assert.rejects(stream.next(), { name: 'AbortError' });
  controller.abort();
  await aborted;
  for (let count = 0; count < 50; count++) {
    if (!(await pad.status()).connections.length) return;
    await delay(5);
  }
  assert.fail('SDK event connection did not close');
});
