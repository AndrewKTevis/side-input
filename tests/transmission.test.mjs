import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, rm, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import { ensureServer } from '../src/client.mjs';
import { decodeSSE } from '../src/sse.mjs';

const ROOT = fileURLToPath(new URL('../.test-data/', import.meta.url));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6QmIAAAAASUVORK5CYII=', 'base64');
async function fixture(t, options = {}) {
  await mkdir(ROOT, { recursive: true });
  const dataDir = await mkdtemp(path.join(ROOT, 'transfer-'));
  const app = await startServer({ host: '127.0.0.1', port: 0, dataDir, quiet: true, ...options });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const headers = { Authorization: `Bearer ${app.adminToken}` };
  return { app, dataDir, headers };
}
async function rawRequest(url, headers, body, method = 'POST') {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.once('error', reject); req.end(body);
  });
}

test('raw image transfer preserves bytes; authenticated ETag revalidation and HEAD do not bypass access', async t => {
  const { app, headers } = await fixture(t);
  const upload = await fetch(`${app.url}/api/assets`, { method: 'POST', headers: { ...headers, 'Content-Type': 'image/png', 'X-Asset-Name': encodeURIComponent('截图 你好.png') }, body: PNG });
  assert.equal(upload.status, 201);
  const asset = await upload.json();
  assert.equal(asset.name, '截图 你好.png');
  assert.equal(asset.bytes, PNG.length);
  const fetched = await fetch(app.url + asset.url, { headers });
  assert.deepEqual(Buffer.from(await fetched.arrayBuffer()), PNG);
  const etag = fetched.headers.get('etag');
  assert.match(etag, /^"a_/);
  assert.match(fetched.headers.get('cache-control'), /private.*must-revalidate/);
  const head = await fetch(app.url + asset.url, { method: 'HEAD', headers });
  assert.equal(head.headers.get('content-length'), String(PNG.length));
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  assert.equal(head.headers.get('etag'), etag);
  const cached = await fetch(app.url + asset.url, { headers: { ...headers, 'If-None-Match': `W/${etag}` } });
  assert.equal(cached.status, 304);
  assert.equal((await cached.arrayBuffer()).byteLength, 0);
  const rejected = await fetch(app.url + asset.url, { headers: { 'If-None-Match': etag } });
  assert.equal(rejected.status, 401);
  const jsonUpload = await fetch(`${app.url}/api/assets`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'old-client.png', mime: 'image/png', data: PNG.toString('base64') }) });
  assert.equal((await jsonUpload.json()).id, asset.id);
});

test('invalid, oversized, and interrupted uploads leave no partial assets', async t => {
  const { app, headers, dataDir } = await fixture(t);
  const invalid = await fetch(`${app.url}/api/assets`, { method: 'POST', headers: { ...headers, 'Content-Type': 'image/jpeg' }, body: PNG });
  assert.equal(invalid.status, 400);
  const badName = await fetch(`${app.url}/api/assets`, { method: 'POST', headers: { ...headers, 'Content-Type': 'image/png', 'X-Asset-Name': '%wrong' }, body: PNG });
  assert.equal(badName.status, 400);
  const oversized = await rawRequest(`${app.url}/api/assets`, { ...headers, 'Content-Type': 'image/png', 'Content-Length': 12 * 1024 * 1024 + 1 });
  assert.equal(oversized.status, 413);
  await new Promise(resolve => {
    const req = http.request(`${app.url}/api/assets`, { method: 'POST', headers: { ...headers, 'Content-Type': 'image/png', 'Content-Length': PNG.length + 100 } });
    req.on('error', () => {});
    req.on('close', resolve);
    req.write(PNG.subarray(0, 20), () => setTimeout(() => req.destroy(), 20));
  });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(await readdir(path.join(dataDir, 'assets')), []);
  assert.equal((await fetch(`${app.url}/api/health`)).status, 200);
});

test('live Host validation follows injected interface changes while unknown hosts stay forbidden', async t => {
  let clock = 1000;
  let address = '192.168.50.25';
  const { app, headers } = await fixture(t, { host: '0.0.0.0', networkClock: () => clock, networkInterfaceProvider: () => ({ WiFi: [{ address, family: 'IPv4', internal: false }] }) });
  const requestAs = host => rawRequest(`${app.url}/api/admin/status`, { ...headers, Host: `${host}:${app.port}` }, undefined, 'GET');
  assert.equal((await requestAs(address)).status, 200);
  address = '192.168.50.44'; clock += 250;
  const updated = await requestAs(address);
  assert.equal(updated.status, 200);
  assert.equal(JSON.parse(updated.body).urls[0], `http://${address}:${app.port}`);
  assert.equal((await requestAs('192.168.50.25')).status, 403);
  assert.equal((await requestAs('attacker.invalid')).status, 403);
});

test('an occupied port produces a useful error without leaving a server lock', async t => {
  await mkdir(ROOT, { recursive: true });
  const dataDir = await mkdtemp(path.join(ROOT, 'port-conflict-'));
  const occupied = http.createServer((_req, res) => { res.writeHead(404); res.end(); });
  await new Promise(resolve => occupied.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => occupied.close(resolve)); await rm(dataDir, { recursive: true, force: true }); });
  const port = occupied.address().port;
  await assert.rejects(startServer({ dataDir, host: '127.0.0.1', port, quiet: true }), error => error.code === 'EADDRINUSE' && error.message.includes(`Port ${port}`));
  await assert.rejects(ensureServer({ dataDir, host: '127.0.0.1', port }), error => error.code === 'PORT_IN_USE');
  assert.ok(!(await readdir(dataDir)).includes('.server-lock'));
  assert.ok(!(await readdir(dataDir)).includes('.startup-lock'));
});

test('SSE decoder handles every UTF-8 and CRLF split and rejects oversized incomplete frames', async () => {
  async function* chunks(buffer) { for (const byte of buffer) yield Buffer.from([byte]); }
  const wire = Buffer.from(': heartbeat\r\nevent: change\r\nid: 0\r\ndata: {"text":"中文✓"}\r\n\r\ndata: {\rdata: "next":true\rdata: }\r\r');
  const frames = [];
  for await (const frame of decodeSSE(chunks(wire))) frames.push(frame);
  assert.equal(frames.length, 2);
  assert.equal(frames[0].id, '0');
  assert.equal(JSON.parse(frames[0].data).text, '中文✓');
  assert.deepEqual(JSON.parse(frames[1].data), { next: true });
  await assert.rejects(async () => { for await (const ignored of decodeSSE(chunks(Buffer.from('data: ' + 'x'.repeat(200))), { maxFrameBytes: 100 })) void ignored; }, { code: 'EVENT_TOO_LARGE' });
  const incomplete = [];
  for await (const frame of decodeSSE(chunks(Buffer.from('data: {"lost":true}')))) incomplete.push(frame);
  assert.deepEqual(incomplete, []);
});
