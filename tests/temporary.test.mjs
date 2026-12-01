import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { SideInputClient, discoverServer } from '../src/client.mjs';
import { startServer } from '../src/server.mjs';
import { temporaryRoot } from '../src/temporary.mjs';

const testData = fileURLToPath(new URL('../.test-data/', import.meta.url));
const namespace = () => path.join(testData, `ephemeral-${randomUUID()}`);
async function absent(dir) {
  try { await access(dir); return false; }
  catch (error) { if (error.code === 'ENOENT') return true; throw error; }
}
async function removed(dir) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await absent(dir)) return;
    await pause(30);
  }
  assert.fail('Temporary work directory was not removed.');
}
function choice(title, owner) {
  return { kind: 'choice', title, owner, config: { options: [{ id: 'a', label: '一' }, { id: 'b', label: '二' }] } };
}

test('temporary clients share the live service, finish independently, and remove the run without creating durable data', async t => {
  const options = { temporary: true, host: '127.0.0.1', port: 0, dataDir: namespace() };
  const root = temporaryRoot(options.dataDir, options.port);
  const first = new SideInputClient(options), second = new SideInputClient(options);
  t.after(async () => {
    const active = await discoverServer(options);
    if (active) {
      const client = new SideInputClient(active);
      await client.request('/api/admin/shutdown', { method: 'POST', body: {} });
    }
    await removed(root);
  });
  assert.equal(await discoverServer(options), null);
  assert.equal(await absent(root), true);
  await mkdir(root, { mode: 0o700 });
  const deadPid = 2147483647;
  const interruptedLock = path.join(root, `.startup-lock.${deadPid}.${'a'.repeat(32)}.tmp`);
  await writeFile(interruptedLock, '');
  const interruptedRun = await mkdtemp(path.join(root, 'run-'));
  await writeFile(path.join(interruptedRun, '.server-lock'), JSON.stringify({ pid: deadPid, nonce: 'old' }));

  const one = await first.create(choice('第一条', 'chat-a'));
  assert.equal(await absent(interruptedLock), true);
  assert.equal(await absent(interruptedRun), true);
  const two = await second.create(choice('第二条', 'chat-a'));
  const three = await second.create(choice('并行会话', 'chat-b'));
  assert.equal(one.launch.firstUse, true);
  assert.equal(two.launch.firstUse, false);
  assert.equal(three.launch.firstUse, true);
  assert.equal(one.launch.baseUrl, three.launch.baseUrl);
  assert.equal(new URL(one.launch.url).hash, `#session=${one.id}`);
  assert.equal(first.connection.url, second.connection.url);
  assert.equal(first.connection.status.temporary, true);
  assert.equal(await absent(options.dataDir), true);
  await assert.rejects(first.finish(one.id), error => error.code === 'SESSION_OPEN');
  const data = { revision: 1, submissionId: 'example-submit', data: { selected: ['b'] } };
  await first.request(`/api/sessions/${one.id}/submit`, { method: 'POST', body: data });
  assert.equal((await second.result(one.id)).status, 'completed');
  assert.equal((await first.finish(one.id)).closing, false);
  assert.equal((await second.get(three.id)).status, 'open');
  for (const {id} of [two, three]) await second.update(id, { status: 'cancelled' });
  assert.equal((await first.finish(two.id)).closing, false);
  assert.equal((await second.finish(three.id)).closing, true);
  const previousDir = first.connection.dataDir;
  await removed(root);
  assert.equal(await absent(previousDir), true);
  await assert.rejects(first.result(one.id), error => error.code === 'NOT_RUNNING');
  assert.equal(await absent(root), true, 'Looking for a finished task does not start a new service.');

  const next = await first.create(choice('同一对话再次打开', 'chat-a'));
  assert.equal(next.launch.firstUse, false, 'The same Agent remembers first use after cleanup.');
  await first.update(next.id, { status: 'cancelled' });
  await first.finish(next.id);
  await removed(root);
  assert.equal(await absent(options.dataDir), true);
});

test('empty services and uncollected work expire even while a browser polls state', async t => {
  for (const status of ['empty', 'open', 'completed']) await t.test(status, async t => {
    const root = temporaryRoot(namespace(), 0);
    await mkdir(root, { mode: 0o700 });
    const dataDir = await mkdtemp(path.join(root, 'run-'));
    const app = await startServer({ host: '127.0.0.1', port: 0, dataDir, quiet: true, temporary: true,
      emptyIdleMs: status === 'empty' ? 220 : 5000, waitingIdleMs: status === 'open' ? 220 : 5000, resultIdleMs: 220 });
    t.after(() => app.close());
    if (status !== 'empty') {
      const session = await app.store.create(choice('无人继续的会话', 'test'));
      if (status === 'completed') await app.store.submit(session.id, { revision: 1, submissionId: 'done', data: { selected: ['a'] } }, 'admin');
    }
    const headers = { Authorization: `Bearer ${app.adminToken}` };
    let available = true;
    for (let attempt = 0; attempt < 50 && available; attempt++) {
      available = await fetch(app.url + '/api/state', { headers }).then(response => response.ok, () => false);
      await pause(30);
    }
    assert.equal(available, false);
    await removed(root);
  });
});

test('opening a pending task from a paired device restarts the idle period', async t => {
  const root = temporaryRoot(namespace(), 0);
  await mkdir(root, { mode: 0o700 });
  const dataDir = await mkdtemp(path.join(root, 'run-'));
  const app = await startServer({ host: '127.0.0.1', port: 0, dataDir, quiet: true, temporary: true,
    waitingIdleMs: 1200 });
  t.after(() => app.close());
  const { token } = await app.store.addDevice({ name: 'QA tablet' });
  const task = await app.store.create(choice('等待输入的会话', 'test'));
  await pause(700);
  const opened = await fetch(app.url + '/api/sessions/' + task.id, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(opened.status, 200);
  assert.equal((await opened.json()).id, task.id);
  await pause(650);
  const health = await fetch(app.url + '/api/health');
  await health.json();
  assert.equal(health.status, 200, 'The service is still running past its original idle deadline.');
  await removed(root);
});

test('the last receipt waits for an incoming annotated session before closing', async t => {
  const root = temporaryRoot(namespace(), 0);
  await mkdir(root, { mode: 0o700 });
  const dataDir = await mkdtemp(path.join(root, 'run-'));
  const app = await startServer({ host: '127.0.0.1', port: 0, dataDir, quiet: true, temporary: true });
  t.after(() => app.close());
  const client = new SideInputClient({ url: app.url, token: app.adminToken });
  const previous = await client.create(choice('准备退出的会话', 'a'));
  await app.store.submit(previous.id, { revision: 1, submissionId: 'finished', data: { selected: ['a'] } }, 'admin');
  const input = Buffer.from(JSON.stringify({
    kind: 'annotate', title: '下一位 Agent', owner: 'b', activate: true,
    image: { mime: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6QmIAAAAASUVORK5CYII=' },
  }));
  const arrived = new Promise(resolve => app.server.once('request', resolve));
  let upload;
  const finished = new Promise((resolve, reject) => {
    upload = request(`${app.url}/api/sessions`, { method: 'POST', headers: {
      Authorization: `Bearer ${app.adminToken}`, 'Content-Type': 'application/json', 'Content-Length': input.length,
    } }, response => {
      let text = '';
      response.setEncoding('utf8').on('data', chunk => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, session: JSON.parse(text) }));
      response.on('error', reject);
    });
    upload.on('error', reject);
  });
  finished.catch(() => {});
  try {
    upload.write(input.subarray(0, 8));
    await arrived;
    assert.equal((await client.finish(previous.id)).closing, true);
    await pause(220);
    assert.equal(app.server.listening, true);
    upload.end(input.subarray(8));
    const { status, session } = await finished;
    assert.equal(status, 201);
    assert.equal(session.status, 'open');
    assert.match(session.config.image, /^\/api\/assets\//);
    assert.equal((await client.status()).activeSessionId, session.id);
    assert.equal((await client.request(session.config.image, { binary: true })).mime, 'image/png');
    await client.update(session.id, { status: 'cancelled' });
    await client.finish(session.id);
    await removed(root);
  } finally { upload.destroy(); }
});
