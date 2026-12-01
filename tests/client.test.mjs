import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile, readFile, readdir, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { SideInputClient, imageInfo, ensureServer, discoverServer, withStartupLock } from '../src/client.mjs';
import { ensureConfig, VERSION } from '../src/config.mjs';
import { startServer } from '../src/server.mjs';

const ROOT = fileURLToPath(new URL('../.test-data/', import.meta.url));
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6QmIAAAAASUVORK5CYII=', 'base64');

test('concurrent first launches publish one complete credential without rotating identity', async t => {
  await mkdir(ROOT, { recursive: true });
  const dataDir = await mkdtemp(path.join(ROOT, 'identity-race-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  let complete = false;
  let observations = 0;
  const observe = (async () => {
    while (!complete) {
      try {
        const raw = await readFile(path.join(dataDir, 'config.json'), 'utf8');
        const config = JSON.parse(raw);
        assert.equal(typeof config.adminToken, 'string');
        assert.ok(config.adminToken.length >= 32);
        observations++;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      await new Promise(resolve => setImmediate(resolve));
    }
  })();
  let configs;
  try { configs = await Promise.all(Array.from({ length: 64 }, () => ensureConfig(dataDir))); }
  finally { complete = true; }
  await observe;
  assert.equal(new Set(configs.map(config => config.adminToken)).size, 1);
  const persisted = JSON.parse(await readFile(path.join(dataDir, 'config.json'), 'utf8'));
  assert.equal(persisted.adminToken, configs[0].adminToken);
  assert.deepEqual(await readdir(dataDir), ['config.json']);
  assert.ok(observations > 0, 'Observer should see a complete published credential.');
  assert.equal((await ensureConfig(dataDir)).adminToken, persisted.adminToken);
});

test('startup locks serialize callers and an old owner never removes a replacement lock', async t => {
  await mkdir(ROOT, { recursive: true });
  const dataDir = await mkdtemp(path.join(ROOT, 'startup-ownership-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  let active = 0;
  const seen = new Set();
  await Promise.all(Array.from({ length: 6 }, () => withStartupLock(dataDir, async () => {
    assert.equal(++active, 1);
    const lock = JSON.parse(await readFile(path.join(dataDir, '.startup-lock'), 'utf8'));
    assert.equal(lock.pid, process.pid);
    seen.add(lock.nonce);
    await new Promise(resolve => setImmediate(resolve));
    active--;
  })));
  assert.equal(seen.size, 6);
  assert.deepEqual(await readdir(dataDir), []);
  await withStartupLock(dataDir, async () => {
    await unlink(path.join(dataDir, '.startup-lock'));
    await writeFile(path.join(dataDir, '.startup-lock'), JSON.stringify({ pid: process.pid, nonce: 'new-owner' }));
  });
  assert.equal(JSON.parse(await readFile(path.join(dataDir, '.startup-lock'), 'utf8')).nonce, 'new-owner');
});

test('concurrent server startup publishes one complete authoritative lock', async t => {
  await mkdir(ROOT, { recursive: true });
  const dataDir = await mkdtemp(path.join(ROOT, 'server-lock-race-'));
  const results = await Promise.allSettled(Array.from({ length: 12 }, () => startServer({ dataDir, host: '127.0.0.1', port: 0, quiet: true })));
  const apps = results.filter(result => result.status === 'fulfilled').map(result => result.value);
  t.after(async () => { await Promise.all(apps.map(app => app.close())); await rm(dataDir, { recursive: true, force: true }); });
  assert.equal(apps.length, 1);
  for (const result of results.filter(result => result.status === 'rejected')) assert.match(result.reason.message, /Side Input is already running/);
  const lock = JSON.parse(await readFile(path.join(dataDir, '.server-lock'), 'utf8'));
  assert.equal(lock.pid, process.pid);
  assert.equal(typeof lock.nonce, 'string');
  await apps[0].close();
  assert.ok(!(await readdir(dataDir)).some(name => name.includes('.server-lock')));
});

test('image upload detects actual bytes, not filename extensions', () => {
  assert.deepEqual(imageInfo(pixel), { mime: 'image/png', width: 1, height: 1 });
  assert.throws(() => imageInfo(Buffer.from('<svg/>')), /PNG/);
  const truncated = pixel.subarray(0, 20);
  assert.throws(() => imageInfo(truncated), /PNG/);
  const huge = Buffer.from(pixel); huge.writeUInt32BE(100000, 16);
  assert.throws(() => imageInfo(huge), { code: 'IMAGE_DIMENSIONS' });
});

test('JPEG display dimensions follow EXIF rotation rather than raw sensor orientation', () => {
  const exif = Buffer.alloc(32);
  exif.write('Exif\0\0', 0, 'ascii');
  exif.write('II', 6, 'ascii'); exif.writeUInt16LE(42, 8); exif.writeUInt32LE(8, 10);
  exif.writeUInt16LE(1, 14);
  exif.writeUInt16LE(0x0112, 16); exif.writeUInt16LE(3, 18); exif.writeUInt32LE(1, 20); exif.writeUInt16LE(6, 24);
  const app1 = Buffer.alloc(4); app1[0] = 0xff; app1[1] = 0xe1; app1.writeUInt16BE(exif.length + 2, 2);
  const sof = Buffer.from([0xff, 0xc0, 0, 8, 8, 0, 50, 0, 100, 0]);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), app1, exif, sof, Buffer.from([0xff, 0xd9])]);
  assert.deepEqual(imageInfo(jpeg), { mime: 'image/jpeg', width: 50, height: 100 });
});

test('client refuses to send local agent credentials to a remote or credential-bearing URL', () => {
  for (const url of ['https://attacker.invalid', 'http://127.0.0.1.attacker.invalid', 'http://user:password@localhost', 'file:///tmp/socket']) {
    assert.throws(() => new SideInputClient({ url, token: 'secret' }), /localhost/);
  }
});

test('device logout revokes bearer and cookie access and closes its live stream', async t => {
  await mkdir(ROOT, { recursive: true });
  const dataDir = await mkdtemp(path.join(ROOT, 'logout-'));
  const app = await startServer({ host: '127.0.0.1', port: 0, dataDir, quiet: true });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const adminHeaders = { Authorization: `Bearer ${app.adminToken}`, 'Content-Type': 'application/json' };
  const status = await (await fetch(`${app.url}/api/admin/status`, { headers: adminHeaders })).json();
  const paired = await fetch(`${app.url}/api/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: status.pairing.code, name: 'logout-device' }) });
  const oldCookie = paired.headers.getSetCookie().find(value => value.startsWith('tb_device=')).split(';')[0];
  const device = await paired.json();
  const stream = await fetch(`${app.url}/api/events`, { headers: { Authorization: `Bearer ${device.token}` }, signal: AbortSignal.timeout(3000) });
  const reader = stream.body.getReader();
  await reader.read();
  const logout = await fetch(`${app.url}/api/logout`, { method: 'POST', headers: { Authorization: `Bearer ${device.token}`, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(logout.status, 200);
  assert.ok(logout.headers.getSetCookie().some(value => value.startsWith('tb_device=;') && value.includes('Max-Age=0')));
  while (!(await reader.read()).done) { /* Drain the close hint, then EOF. */ }
  for (const headers of [{ Authorization: `Bearer ${device.token}` }, { Cookie: oldCookie }]) {
    assert.equal((await fetch(`${app.url}/api/state`, { headers })).status, 401);
  }
  assert.equal((await (await fetch(`${app.url}/api/admin/status`, { headers: adminHeaders })).json()).devices.length, 0);
  const adminLogout = await fetch(`${app.url}/api/logout`, { method: 'POST', headers: adminHeaders, body: '{}' });
  assert.equal(adminLogout.status, 200);
  assert.equal((await fetch(`${app.url}/api/admin/status`, { headers: adminHeaders })).status, 200, 'Browser logout must not destroy the machine-wide agent credential.');
});

test('concurrent local clients share one daemon; paths with spaces and graceful stop work', async t => {
  await mkdir(ROOT, { recursive: true });
  const dataDir = await mkdtemp(path.join(ROOT, 'daemon space-'));
  let connection;
  t.after(async () => {
    if (connection) {
      const client = new SideInputClient({ url: connection.url, token: connection.token, dataDir });
      await client.request('/api/admin/shutdown', { method: 'POST', body: {} }).catch(() => {});
      for (let count = 0; count < 40 && await discoverServer({ dataDir, port: 0 }); count++) await new Promise(resolve => setTimeout(resolve, 50));
    }
    await rm(dataDir, { recursive: true, force: true });
  });
  const [one, two] = await Promise.all([ensureServer({ dataDir, port: 0, host: '127.0.0.1' }), ensureServer({ dataDir, port: 0, host: '127.0.0.1' })]);
  connection = one;
  assert.equal(one.url, two.url);
  assert.equal(one.runtime.pid, two.runtime.pid);
  const client = new SideInputClient({ url: one.url, token: one.token, dataDir });
  const png = path.join(dataDir, 'sample image.png');
  await writeFile(png, pixel);
  const asset = await client.uploadImage(png);
  assert.equal(asset.width, 1);
  assert.ok(asset.url.startsWith('/api/assets/'));
  const source = path.join(dataDir, 'interaction.html');
  await writeFile(source, '<!doctype html><button onclick="SideInput.submit({ok:true})">提交</button>');
  const session = await client.create({ kind: 'custom', title: '本机自定义应用', htmlPath: source, owner: 'sdk-test' });
  assert.match(session.config.html, /SideInput.submit/);
  await client.updateState(session.id, { title: '实时更新的数据' });
  assert.equal((await client.getState(session.id)).state.title, '实时更新的数据');
  assert.equal((await client.get(session.id)).revision, 1);
  assert.equal((await client.status()).activeSessionId, session.id);
  assert.equal((await client.result(session.id)).status, 'open');
  await client.note(session.id, '电脑上解释刚才的标记');
  assert.equal((await client.result(session.id)).notes.length, 1);
});

test('a long-lived local SDK client recovers after the daemon is stopped', async t => {
  await mkdir(ROOT, { recursive: true });
  const dataDir = await mkdtemp(path.join(ROOT, 'reconnect-'));
  const client = new SideInputClient({ dataDir, host: '127.0.0.1', port: 0 });
  t.after(async () => {
    const current = await discoverServer({ dataDir, port: 0 });
    if (current) await new SideInputClient({ url: current.url, token: current.token, dataDir }).request('/api/admin/shutdown', { method: 'POST', body: {} });
    for (let i = 0; i < 40 && await discoverServer({ dataDir, port: 0 }); i++) await new Promise(resolve => setTimeout(resolve, 50));
    await rm(dataDir, { recursive: true, force: true });
  });
  await client.status();
  const firstPid = client.connection.runtime.pid;
  await client.request('/api/admin/shutdown', { method: 'POST', body: {} });
  for (let i = 0; i < 40 && await discoverServer({ dataDir, port: 0 }); i++) await new Promise(resolve => setTimeout(resolve, 50));
  const status = await client.status();
  assert.equal(status.version, VERSION);
  assert.notEqual(client.connection.runtime.pid, firstPid);
});
