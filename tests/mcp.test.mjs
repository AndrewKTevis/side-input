import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import { access, mkdir, mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { runMcp, callBridgeTool, compactData } from '../src/mcp.mjs';
import { CLI_PATH, discoverServer, SideInputClient } from '../src/client.mjs';
import { startServer } from '../src/server.mjs';
import { listTemporaryRuns, temporaryRoot } from '../src/temporary.mjs';

const ROOT = fileURLToPath(new URL('../.test-data/', import.meta.url));
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6QmIAAAAASUVORK5CYII=';
const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'integration-tests', version: '1' } } };

function reader(stream) {
  let buffer = '';
  const messages = [];
  const waiters = new Map();
  stream.setEncoding('utf8');
  stream.on('data', chunk => {
    buffer += chunk;
    let cut;
    while ((cut = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, cut); buffer = buffer.slice(cut + 1);
      const parsed = JSON.parse(line); // Any stdout diagnostic is a test failure.
      messages.push(parsed);
      waiters.get(parsed.id)?.(parsed); waiters.delete(parsed.id);
    }
  });
  return {
    messages,
    async get(id) {
      const existing = messages.find(message => message.id === id);
      if (existing) return existing;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { waiters.delete(id); reject(new Error(`No MCP response for ${id}`)); }, 5000);
        waiters.set(id, value => { clearTimeout(timer); resolve(value); });
      });
    },
  };
}

test('MCP remains usable after unknown modern probe, malformed JSON and invalid tools', async () => {
  const input = new PassThrough(), output = new PassThrough();
  const server = runMcp({ input, output, client: { status: async () => ({ devices: [], marker: '中文✓' }) } });
  const replies = reader(output);
  const send = message => input.write(`${JSON.stringify(message)}\n`);
  send({ jsonrpc: '2.0', id: 0, method: 'server/discover' });
  assert.equal((await replies.get(0)).error.code, -32601);
  send(initialize);
  const { protocolVersion, serverInfo } = (await replies.get(1)).result;
  assert.equal(protocolVersion, '2025-11-25');
  assert.equal(serverInfo.name, 'side-input');
  assert.equal(serverInfo.title, 'Side Input');
  input.write('{broken JSON}\n');
  assert.equal((await replies.get(null)).error.code, -32700);
  send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'side_input_result', arguments: { session_id: 'x', wait_seconds: 26 } } });
  assert.equal((await replies.get(2)).error.code, -32602);
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'side_input_status', arguments: {} } });
  assert.equal((await replies.get(3)).result.structuredContent.marker, '中文✓');
  send({ jsonrpc: '2.0', id: 4, method: 'tools/list' });
  const { tools } = (await replies.get(4)).result;
  assert.ok(tools.some(tool => tool.name === 'side_input_open'));
  assert.ok(tools.every(tool => tool.name.startsWith('side_input_')));
  send({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'touchbridge_status', arguments: {} } });
  assert.equal((await replies.get(5)).result.structuredContent.marker, '中文✓');
  input.end(); await server.finished;
});

test('cancelling a long poll aborts its request without blocking another request', async () => {
  const input = new PassThrough(), output = new PassThrough();
  let startedResolve, aborted = false;
  const started = new Promise(resolve => { startedResolve = resolve; });
  const server = runMcp({ input, output, client: {
    result: async (_id, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => { aborted = true; reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
      startedResolve();
    }),
  } });
  const replies = reader(output);
  const send = message => input.write(`${JSON.stringify(message)}\n`);
  send(initialize); await replies.get(1);
  send({ jsonrpc: '2.0', id: 'waiting', method: 'tools/call', params: { name: 'side_input_result', arguments: { session_id: 'task', wait_seconds: 25 } } });
  await started;
  send({ jsonrpc: '2.0', id: 'ping', method: 'ping' });
  assert.deepEqual((await replies.get('ping')).result, {});
  send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'waiting' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(aborted, true);
  assert.ok(!replies.messages.some(message => message.id === 'waiting'));
  input.end(); await server.finished;
});

test('MCP rejects malformed values and oversized frames, then resumes cleanly', async () => {
  const input = new PassThrough(), output = new PassThrough(), diagnostics = new PassThrough();
  let diagnosticText = '';
  diagnostics.on('data', chunk => { diagnosticText += chunk; });
  const server = runMcp({ input, output, diagnostics, client: { create: async args => ({ ...args, id: 'unicode-task', config: {} }) } });
  const replies = reader(output);
  input.write('  \nnull\n[]\n42\n');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(replies.messages.filter(message => message.error?.code === -32600).length, 3);
  input.write(`${JSON.stringify(initialize)}\n`); await replies.get(1);
  input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: 'invalid' })}\n`);
  input.write('x'.repeat(2 * 1024 * 1024 + 1));
  input.write('\n');
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'ping', params: null })}\n`);
  assert.equal((await replies.get(9)).error.code, -32602);
  const message = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'side_input_open', arguments: { kind: 'sketch', title: '中文边界✓' } } }) + '\n');
  for (const byte of message) input.write(Buffer.from([byte]));
  assert.equal((await replies.get(10)).result.structuredContent.title, '中文边界✓');
  assert.equal(replies.messages.filter(message => message.error?.message.includes('2 MiB')).length, 1);
  assert.equal(diagnosticText, '');
  input.end(); await server.finished;
});

test('large pen data is bounded for model context without mutating original vectors', () => {
  const points = Array.from({ length: 6000 }, (_, index) => ({ x: index / 10, y: 30, p: 0.3, t: index }));
  const data = { width: 1200, height: 800, strokes: [{ id: 'a', tool: 'pen', color: '#222222', width: 3, points }] };
  const compact = compactData(data);
  assert.equal(compact.pointCount, 6000);
  assert.ok(JSON.stringify(compact).length < 2000);
  assert.equal(data.strokes[0].points.length, 6000);
});

test('a result with an oversized preview stays available for export even when finish was requested', async () => {
  const client = {
    result: async () => ({ status: 'completed', sessionId: 'round-one', kind: 'sketch', revision: 2,
      result: { data: { width: 400, height: 300, strokes: [] }, previewUrl: '/api/assets/preview' }, notes: [] }),
    request: async () => ({ mime: 'image/png', buffer: Buffer.alloc(1024 * 1024 + 1) }),
    finish: async () => assert.fail('Kept the result for export before finishing'),
  };
  const result = await callBridgeTool(client, 'side_input_result', { session_id: 'round-one', finish: true });
  assert.match(result.structuredContent.previewHint, /side_input_export/);
  assert.equal(result.structuredContent.lifecycle, undefined);
});

test('the chat announcement uses short plain lines and keeps the QR optional', async () => {
  const launch = { firstUse: true, lanAvailable: true, ip: '192.0.2.10', port: 43127,
    url: 'http://192.0.2.10:43127/?open=1#session=test', requiresCode: false };
  const client = { create: async ({ kind }) => ({ status: 'open', kind, config: { tools: ['pen', 'pan'] }, launch }) };
  const args = { title: '试笔', kind: 'sketch', owner: 'chat' };
  const first = await callBridgeTool(client, 'side_input_open', args);
  const message = first.structuredContent.chatText;
  assert.equal(message, ['Scan the QR code to open the task.', `[Open task](${launch.url})`, 'Computer address `192.0.2.10:43127`', 'Connect the device and computer to the same local network.'].join('\n'));
  assert.doesNotMatch(message, /[,，]/);
  assert.ok(first.content.some(item => item.type === 'image'));
  const next = await callBridgeTool(client, 'side_input_open', { ...args, show_qr: false });
  assert.doesNotMatch(next.structuredContent.chatText, /Scan the QR code/);
  assert.ok(!next.content.some(item => item.type === 'image'));
  const choice = await callBridgeTool(client, 'side_input_open', { ...args, kind: 'choice' });
  assert.doesNotMatch(choice.structuredContent.chatText, /Apple Pencil/);
});

test('actual MCP subprocess opens, receives, previews and exports an isolated session', async t => {
  await mkdir(ROOT, { recursive: true });
  const dataDir = await mkdtemp(path.join(ROOT, 'mcp with spaces-'));
  const app = await startServer({ host: '127.0.0.1', port: 0, dataDir, quiet: true });
  const child = spawn(process.execPath, [CLI_PATH, 'mcp', '--persistent', '--data-dir', dataDir], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.setEncoding('utf8'); child.stderr.on('data', chunk => { stderr += chunk; });
  const exit = new Promise(resolve => child.once('exit', resolve));
  t.after(async () => { child.stdin.end(); await exit; await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const replies = reader(child.stdout);
  const send = message => child.stdin.write(`${JSON.stringify(message)}\n`);
  send(initialize); await replies.get(1);
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'side_input_open', arguments: { kind: 'sketch', title: 'MCP完整回传', owner: 'test-thread', config: { width: 640, height: 480 } } } });
  const opened = await replies.get(2);
  assert.ok(!opened.result?.isError, JSON.stringify(opened));
  const session = opened.result.structuredContent;
  assert.equal(session.owner, 'test-thread');
  const stroke = { id: 'first-stroke', tool: 'pen', color: '#243246', width: 3, points: [{ x: 32, y: 44 }, { x: 82, y: 52 }] };
  const response = await fetch(`${app.url}/api/sessions/${session.id}/submit`, {
    method: 'POST', headers: { Authorization: `Bearer ${app.adminToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ revision: 1, submissionId: 'mcp-test', data: { width: 640, height: 480, strokes: [stroke], text: '准确传回中文' }, preview: `data:image/png;base64,${pixel}` }),
  });
  assert.equal(response.status, 200, await response.text());
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'side_input_result', arguments: { session_id: session.id } } });
  const result = (await replies.get(3)).result;
  assert.equal(result.structuredContent.status, 'completed');
  assert.equal(result.structuredContent.sessionId, session.id);
  assert.equal(result.structuredContent.revision, session.revision);
  assert.equal(result.structuredContent.result.data.strokeCount, 1);
  assert.equal(result.structuredContent.result.data.pointCount, 2);
  assert.equal(result.structuredContent.result.data.strokes, undefined);
  assert.equal(result.structuredContent.result.data.text, '准确传回中文');
  assert.equal(result.content.find(item => item.type === 'image').data, pixel);
  send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'side_input_export', arguments: { session_id: session.id } } });
  const exported = (await replies.get(4)).result.structuredContent;
  assert.ok(exported.files.length >= 2);
  assert.ok(exported.files.every(file => file.startsWith(dataDir)));
  const jsonFile = exported.files.find(file => file.endsWith('.json'));
  const raw = JSON.parse(await readFile(jsonFile, 'utf8'));
  assert.equal(raw.result.data.text, '准确传回中文');
  assert.deepEqual(raw.result.data.strokes, [stroke]);
  assert.equal(stderr, '');
});

test('two independent MCP agents share a fixed port across project paths and release only their own sessions', async t => {
  const probe = createServer();
  await new Promise((resolve, reject) => probe.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const projectPaths = ['agent-a', 'agent-b'].map(name => path.join(ROOT, `${name}-${randomUUID()}`));
  const root = temporaryRoot(projectPaths[0], port);
  const options = { port, dataDir: projectPaths[0], temporary: true };
  const image = path.join(tmpdir(), `side-input-test-${randomUUID()}.png`);
  const agents = projectPaths.map(dataDir => {
    const child = spawn(process.execPath, [CLI_PATH, 'mcp', '--data-dir', dataDir, '--host', '127.0.0.1', '--port', String(port)],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const exit = new Promise(resolve => child.once('exit', resolve));
    const replies = reader(child.stdout);
    const send = message => child.stdin.write(`${JSON.stringify(message)}\n`);
    return { child, exit, replies, send, call: async (id, name, args = {}) => {
      send({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
      const reply = await replies.get(id);
      assert.ok(reply.result && !reply.result.isError, JSON.stringify(reply));
      return reply.result.structuredContent;
    } };
  });
  t.after(async () => {
    for (const agent of agents) agent.child.stdin.end();
    await Promise.all(agents.map(agent => agent.exit));
    const live = await discoverServer(options);
    if (live) await new SideInputClient(live).request('/api/admin/shutdown', { method: 'POST', body: {} });
    await rm(image, { force: true });
  });
  await writeFile(image, Buffer.from(pixel, 'base64'));
  for (const agent of agents) agent.send(initialize);
  await Promise.all(agents.map(agent => agent.replies.get(1)));
  const [a, b] = agents;
  const off = await Promise.all([a.call(2, 'side_input_status'), b.call(2, 'side_input_status')]);
  assert.ok(off.every(state => state.running === false));
  await assert.rejects(access(root), error => error.code === 'ENOENT');

  const firstOpen = { kind: 'sketch', title: '第一位 Agent', owner: 'a', request_id: 'first-open' };
  const [first, second] = await Promise.all([
    a.call(3, 'side_input_open', firstOpen),
    b.call(3, 'side_input_open', { kind: 'annotate', title: '第二位 Agent', owner: 'b', request_id: 'first-open', image_path: image }),
  ]);
  assert.equal((await a.call(7, 'side_input_open', firstOpen)).id, first.id);
  assert.equal(first.launch.baseUrl, second.launch.baseUrl);
  assert.notEqual(first.id, second.id);
  assert.match(second.config.image, /^\/api\/assets\//);
  assert.equal(second.config.width, 1);
  const active = await a.call(8, 'side_input_activate', { session_id: first.id });
  assert.equal(active.id, first.id);
  assert.equal(active.revision, first.revision);
  assert.equal(active.launch.url, first.launch.url);
  assert.ok(active.chatText);
  const live = await discoverServer(options);
  const other = await discoverServer({ ...options, dataDir: projectPaths[1] });
  assert.equal(live.runtime.pid, other.runtime.pid);
  assert.equal((await listTemporaryRuns(root)).length, 1);
  assert.equal((await new SideInputClient(live).list()).sessions.length, 2);
  await assert.rejects(access(path.join(live.dataDir, 'server.log')), error => error.code === 'ENOENT');

  await a.call(4, 'side_input_update', { session_id: first.id, status: 'cancelled' });
  assert.equal((await a.call(5, 'side_input_finish', { session_id: first.id })).closing, false);
  assert.equal((await b.call(4, 'side_input_result', { session_id: second.id })).status, 'open');
  await b.call(5, 'side_input_update', { session_id: second.id, status: 'cancelled' });
  assert.equal((await b.call(6, 'side_input_finish', { session_id: second.id })).closing, true);
  for (let i = 0; i < 100 && (await access(root).then(() => true, () => false)); i++) await delay(30);
  await assert.rejects(access(root), error => error.code === 'ENOENT');
  for (const dataDir of projectPaths) await assert.rejects(access(dataDir), error => error.code === 'ENOENT');
  assert.equal((await a.call(6, 'side_input_status')).running, false);
  assert.equal(await discoverServer(options), null);
});
