import http from 'node:http';
import https from 'node:https';
import { mkdir, open, readFile, writeFile, unlink, stat, rename, link } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve, extname, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { randomInt, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { DEFAULT_PORT, PRODUCT_NAME, SAME_NETWORK_HINT, VERSION, allowedHostsFromEnv, resolveDataDir, ensureConfig, atomicJSON } from './config.mjs';
import { Store } from './store.mjs';
import { HttpError, fail, object, text, number, assetUrl } from './validation.mjs';
import { qrSvg } from './qr.mjs';
import { imageInfo } from './images.mjs';
import { NetworkInfo, validateListenHost } from './network.mjs';
import { Discovery } from './discovery.mjs';
import { pelicanRideTask } from '../examples/pelican-ride/bundle.mjs';
import { removeTemporaryRun, temporaryRun, EMPTY_IDLE_MS, RESULT_IDLE_MS, WAITING_IDLE_MS } from './temporary.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const PUBLIC = join(ROOT, 'public');
const MAX_BODY = 24 * 1024 * 1024;
const MAX_ASSET = 12 * 1024 * 1024;
const MAX_NOTE_BODY = 256 * 1024;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
const local = ip => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
const secureEqual = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const first = Buffer.from(a), second = Buffer.from(b);
  return first.length === second.length && timingSafeEqual(first, second);
};

function deviceName(agent = '', capabilities) {
  if (/iPad/.test(agent) || /Macintosh/.test(agent) && capabilities?.maxTouchPoints > 1) return 'iPad';
  if (/iPhone/.test(agent)) return 'iPhone';
  if (/Android/.test(agent)) return 'Android';
  return 'Browser';
}

function json(res, status, data) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
async function readBytes(req, maximum) {
  const header = req.headers['content-length'];
  if (header !== undefined && !/^\d+$/.test(header)) throw new HttpError(400, 'CONTENT_LENGTH', 'Invalid request length.');
  const expected = header === undefined ? null : Number(header);
  if (expected !== null && (!Number.isSafeInteger(expected) || expected > maximum)) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'The request is too large.');
  if (req.aborted || req.destroyed && !req.complete) throw new HttpError(400, 'TRANSFER_ABORTED', 'The transfer was interrupted. Incomplete data was discarded.');
  return new Promise((resolveBody, reject) => {
    let size = 0, settled = false;
    const chunks = [];
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      req.off('data', onData); req.off('end', onEnd); req.off('aborted', onAbort);
      if (error) { req.pause(); reject(error); }
      else resolveBody(result);
    };
    const onData = chunk => {
      size += chunk.length;
      if (size > maximum) { finish(new HttpError(413, 'PAYLOAD_TOO_LARGE', 'The request is too large.')); return; }
      chunks.push(chunk);
    };
    const onEnd = () => {
      if (!req.complete || expected !== null && size !== expected) finish(new HttpError(400, 'TRANSFER_INCOMPLETE', 'The transfer was incomplete. No data was saved.'));
      else finish(null, Buffer.concat(chunks, size));
    };
    const onAbort = () => finish(new HttpError(400, 'TRANSFER_ABORTED', 'The transfer was interrupted. Incomplete data was discarded.'));
    // Keep this once-listener until an error or request GC: an aborted request can
    // emit its error after the aborted event, and must not become unhandled.
    req.once('error', onAbort);
    req.once('aborted', onAbort);
    req.once('end', onEnd);
    req.on('data', onData);
  });
}
async function body(req, maximum = MAX_BODY) {
  if ((req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') throw new HttpError(415, 'CONTENT_TYPE', 'Use application/json for this endpoint.');
  const bytes = await readBytes(req, maximum);
  try { return object(JSON.parse(bytes.toString('utf8'))); }
  catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(400, 'INVALID_JSON', 'The request is not valid JSON.'); }
}
function cookies(req) {
  const result = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0) result[part.slice(0, index).trim()] = part.slice(index + 1).trim();
  }
  return result;
}
function credentials(req, token, store) {
  const authorization = req.headers.authorization;
  const cookie = cookies(req);
  const candidate = authorization ? authorization.replace(/^Bearer /i, '') : cookie.tb_admin || cookie.tb_device;
  if (secureEqual(candidate, token)) return { role: 'admin', id: 'admin' };
  const device = store.deviceForToken(candidate);
  if (device) { const { tokenHash: ignored, ...safe } = device; return { role: 'device', id: device.id, device: safe }; }
  // An expired admin cookie must not mask a valid paired-device cookie.
  if (!authorization && cookie.tb_device && cookie.tb_device !== candidate) {
    const fallback = store.deviceForToken(cookie.tb_device);
    if (fallback) { const { tokenHash: ignored, ...safe } = fallback; return { role: 'device', id: fallback.id, device: safe }; }
  }
  throw new HttpError(401, 'UNAUTHORIZED', 'Connect the device or open the management page on the computer.');
}
function admin(auth) { if (auth.role !== 'admin') throw new HttpError(403, 'ADMIN_REQUIRED', 'This action requires computer access.'); }
function cookieValue(name, value, isTLS, temporary = false) { return `${name}=${value}; HttpOnly; SameSite=Strict; Path=/${temporary ? '' : '; Max-Age=31536000'}${isTLS ? '; Secure' : ''}`; }

export function inspectImage(buffer, claimedMime) {
  const info = imageInfo(buffer);
  if (claimedMime && info.mime !== claimedMime) fail('The image does not match the specified format.');
  return info;
}

async function acquireLock(dataDir) {
  const path = join(dataDir, '.server-lock');
  const nonce = randomBytes(16).toString('hex');
  for (let attempt = 0; attempt < 3; attempt++) {
    const temporary = `${path}.${nonce}.tmp`;
    try {
      try {
        await writeFile(temporary, JSON.stringify({ pid: process.pid, nonce }), { flag: 'wx', mode: 0o600 });
        await link(temporary, path);
      } finally { await unlink(temporary).catch(() => {}); }
      return async () => {
        try { const current = JSON.parse(await readFile(path, 'utf8')); if (current.nonce === nonce) await unlink(path); } catch {}
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let old;
      try { old = JSON.parse(await readFile(path, 'utf8')); }
      catch { throw new Error('Invalid data directory lock. Remove .server-lock after confirming the service is stopped.'); }
      let alive = true;
      try { process.kill(old.pid, 0); } catch (e) { if (e.code === 'ESRCH') alive = false; }
      if (alive) throw new Error('Side Input is already running with this data directory. Connect to the existing service.');
      try { const current = JSON.parse(await readFile(path, 'utf8')); if (current.nonce === old.nonce) await unlink(path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  throw new Error('Could not lock the data directory.');
}

export async function startServer(options = {}) {
  const temporary = options.temporary === true;
  const isTLS = !!options.tlsCert;
  const scheme = isTLS ? 'https' : 'http';
  const listenHost = validateListenHost(options.host || '0.0.0.0');
  let port = options.port ?? DEFAULT_PORT;
  const network = new NetworkInfo({ host: listenHost, port, scheme,
    allowedHosts: [...(options.allowedHosts || []), ...allowedHostsFromEnv()],
    ...(options.networkInterfaceProvider ? { provider: options.networkInterfaceProvider } : {}),
    ...(options.networkClock ? { clock: options.networkClock } : {}) });
  const resolvedDir = resolveDataDir(options.dataDir);
  const dataDir = temporary ? temporaryRun(resolvedDir) : resolvedDir;
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const releaseLock = await acquireLock(dataDir);
  let store, config, server;
  try { config = await ensureConfig(dataDir); store = await new Store(dataDir).init(); }
  catch (error) { await releaseLock(); if (temporary) await removeTemporaryRun(dataDir); throw error; }
  let closing = false;
  let idleTimer, lastWork = Date.now();
  const finishedSessions = new Set();
  const firstSessions = new Map();
  const pendingRequests = new Set();
  const clients = new Set();
  const resultWaiters = new Set();
  const pairAttempts = new Map();
  const rateLimits = new Map();
  let pairing;
  const rotatePairing = () => {
    let code;
    do { code = String(randomInt(100000, 1000000)); } while (code === pairing?.code);
    pairing = { code, expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString() };
    return pairing;
  };
  rotatePairing();
  const freshPairing = () => Date.parse(pairing.expiresAt) > Date.now() ? pairing : rotatePairing();
  const pairingStatus = () => ({ ...freshPairing(), required: store.pairingRequired });
  function armIdleTimer() {
    if (!temporary || closing) return;
    clearTimeout(idleTimer);
    const sessions = [...store.sessions.values()];
    const allFinished = sessions.length > 0 && sessions.every(session => finishedSessions.has(session.id));
    const expectingInput = sessions.some(session => session.status === 'open');
    let limit = options.emptyIdleMs ?? EMPTY_IDLE_MS;
    if (expectingInput) limit = options.waitingIdleMs ?? WAITING_IDLE_MS;
    else if (sessions.length) limit = options.resultIdleMs ?? RESULT_IDLE_MS;
    const remaining = Math.max(0, limit - (Date.now() - lastWork));
    idleTimer = setTimeout(() => {
      if (pendingRequests.size) { idleTimer = setTimeout(armIdleTimer, 200); idleTimer.unref(); return; }
      close().catch(error => process.stderr.write(`Side Input: ${error.message}\n`));
    }, allFinished ? 120 : remaining);
    idleTimer.unref();
  }
  function recordWork() {
    if (!temporary) return;
    lastWork = Date.now(); armIdleTimer();
  }
  function launchFor(session, origin) {
    const report = network.report(true);
    const url = new URL('/', report.recommendedUrl ?? origin);
    const baseUrl = url.href;
    // Make an entry scan load the current app when a plain-address tab is already open.
    url.searchParams.set('open', '1');
    url.hash = new URLSearchParams({ session: session.id }).toString();
    const key = session.owner ? `owner:${session.owner}` : `session:${session.id}`;
    if (!firstSessions.has(key)) firstSessions.set(key, session.id);
    return { url: url.href, baseUrl, ip: url.hostname.replace(/^\[|\]$/g, ''), port,
      firstUse: firstSessions.get(key) === session.id, lanAvailable: !!report.recommendedUrl,
      requiresCode: store.pairingRequired, temporary,
      networkHint: SAME_NETWORK_HINT };
  }
  const discovery = new Discovery(network, () => store.pairingRequired);
  let sequence = 0;
  const hints = [];
  function broadcast(change) {
    if (change.sessionId || change.type === 'device.paired') recordWork();
    const item = { ...change, eventId: ++sequence };
    hints.push(item);
    if (hints.length > 128) hints.shift();
    const frame = `id: ${item.eventId}\nevent: change\ndata: ${JSON.stringify(item)}\n\n`;
    for (const client of clients) client.send(frame);
  }
  store.on('change', broadcast);

  async function saveAssetBytes(bytes, { mime, name = 'image', preview = false } = {}) {
    if (!bytes.length || bytes.length > (preview ? 8 * 1024 * 1024 : MAX_ASSET)) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'The image is too large.');
    const dimensions = inspectImage(bytes, mime);
    if (preview && dimensions.mime !== 'image/png') fail('Use PNG for the preview.');
    const id = `a_${createHash('sha256').update(bytes).digest('hex')}`;
    const metadata = { id, url: `/api/assets/${id}`, name: text(name, 'Filename', 200), ...dimensions, bytes: bytes.length };
    // Read the complete bounded request before creating any file. Only finished
    // immutable content is published; aborted uploads leave no partial asset.
    const destination = join(dataDir, 'assets', `${id}.bin`);
    const temporary = `${destination}.${randomBytes(8).toString('hex')}.tmp`;
    let file;
    try {
      file = await open(temporary, 'wx', 0o600);
      await file.writeFile(bytes);
      await file.sync();
      await file.close(); file = null;
      await rename(temporary, destination);
    } finally { await file?.close().catch(() => {}); await unlink(temporary).catch(() => {}); }
    await atomicJSON(join(dataDir, 'assets', `${id}.json`), metadata);
    return metadata;
  }
  async function saveAsset(input, preview = false) {
    object(input);
    const base64 = text(input.data, 'Image data', Math.ceil(MAX_ASSET * 4 / 3) + 4);
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64) || base64.length % 4 === 1) fail('The image is not valid Base64 data.');
    return saveAssetBytes(Buffer.from(base64, 'base64'), { mime: input.mime, name: input.name ?? (preview ? 'preview.png' : 'image'), preview });
  }
  async function receiveAsset(req) {
    const mime = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (mime === 'application/json') return saveAsset(await body(req));
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime)) throw new HttpError(415, 'CONTENT_TYPE', 'Upload PNG, JPEG, or WebP data, or use application/json.');
    let name = 'image';
    try { if (req.headers['x-asset-name']) name = decodeURIComponent(req.headers['x-asset-name']); }
    catch { fail('Invalid filename encoding.'); }
    text(name, 'Filename', 200);
    const bytes = await readBytes(req, MAX_ASSET);
    return saveAssetBytes(bytes, { mime, name });
  }
  async function serveAsset(req, res, id) {
    let info, handle;
    try {
      info = JSON.parse(await readFile(join(dataDir, 'assets', `${id}.json`), 'utf8'));
      handle = await open(join(dataDir, 'assets', `${id}.bin`), 'r');
    } catch {
      await handle?.close().catch(() => {});
      throw new HttpError(404, 'NOT_FOUND', 'No such asset.');
    }
    try {
      const details = await handle.stat();
      const etag = `"${id}"`;
      const headers = { 'Content-Type': info.mime, 'Content-Length': details.size,
        'Cache-Control': 'private, max-age=0, must-revalidate', Vary: 'Cookie, Authorization',
        ETag: etag, 'Content-Security-Policy': "default-src 'none'" };
      const matches = (req.headers['if-none-match'] || '').split(',').some(value => value.trim() === '*' || value.trim().replace(/^W\//, '') === etag);
      if (matches) {
        delete headers['Content-Length'];
        res.writeHead(304, headers); res.end(); return;
      }
      res.writeHead(200, headers);
      if (req.method === 'HEAD') { res.end(); return; }
      const stream = handle.createReadStream({ autoClose: true });
      handle = null; // pipeline now owns and closes the file descriptor.
      await pipeline(stream, res);
    } finally { await handle?.close().catch(() => {}); }
  }
  function addEventClient(req, res, auth) {
    const client = { res, id: auth.id, role: auth.role, closed: false, heartbeat: null, stalled: null };
    const cleanup = (destroy = false) => {
      if (client.closed) return;
      client.closed = true;
      clearInterval(client.heartbeat); clearTimeout(client.stalled);
      clients.delete(client);
      req.off('aborted', onAbort); res.off('close', onClose); res.off('error', onError); res.off('drain', onDrain);
      if (destroy) res.destroy();
      else if (!res.destroyed && !res.writableEnded) res.end();
    };
    const onAbort = () => cleanup(true);
    const onClose = () => cleanup(false);
    const onError = () => cleanup(true);
    const onDrain = () => { clearTimeout(client.stalled); client.stalled = null; };
    client.close = cleanup;
    client.send = frame => {
      if (client.closed) return;
      if (res.destroyed || res.writableEnded || res.writableLength + Buffer.byteLength(frame) > 256 * 1024) { cleanup(true); return; }
      try {
        if (!res.write(frame) && !client.stalled) {
          client.stalled = setTimeout(() => cleanup(true), 15000); client.stalled.unref();
        }
      } catch { cleanup(true); }
    };
    req.once('aborted', onAbort); res.once('close', onClose); res.once('error', onError); res.on('drain', onDrain);
    clients.add(client);
    client.heartbeat = setInterval(() => client.send(': heartbeat\n\n'), 15000); client.heartbeat.unref();
    return client;
  }
  async function savePreview(url) {
    if (typeof url !== 'string' || !url.startsWith('data:image/png;base64,')) fail('Use a PNG data URL for the preview.');
    return (await saveAsset({ data: url.slice(22), mime: 'image/png', name: 'preview.png' }, true)).url;
  }
  async function checkAssets(input) {
    if (input.config !== undefined) object(input.config, 'config');
    if (input.config?.options !== undefined && !Array.isArray(input.config.options)) fail('Options must be an array.');
    const images = [input.config?.image, input.ui?.panel?.image, ...(input.config?.options || []).map(x => x?.image)].filter(Boolean);
    for (const image of images) {
      assetUrl(image);
      try { await stat(join(dataDir, 'assets', `${image.split('/').at(-1)}.bin`)); }
      catch { throw new HttpError(400, 'MISSING_ASSET', 'Upload the image before creating the task.'); }
    }
  }
  function rateLimit(key, max = 300) {
    const now = Date.now();
    let entry = rateLimits.get(key);
    if (!entry || now - entry.start > 60000) { entry = { start: now, count: 0 }; rateLimits.set(key, entry); }
    if (++entry.count > max) throw new HttpError(429, 'RATE_LIMIT', 'Too many requests. Try again shortly.');
  }

  async function request(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    // srcdoc inherits this policy. Inline scripts are needed in isolated custom
    // apps; their own stricter policy and opaque iframe origin deny host access.
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; font-src 'self'; frame-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'");
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (closing) throw new HttpError(503, 'SHUTTING_DOWN', 'Side Input is shutting down.');
      let base;
      try { base = new URL(`${scheme}://${req.headers.host}`); } catch { throw new HttpError(400, 'BAD_HOST', 'Invalid Host header.'); }
      if (!req.headers.host || !network.allows(base.hostname)) throw new HttpError(403, 'HOST_NOT_ALLOWED', 'This hostname is not allowed. Use the address printed by Side Input.');
      if (req.headers.origin && req.headers.origin !== base.origin) throw new HttpError(403, 'ORIGIN_NOT_ALLOWED', 'Requests from other sites are blocked.');
      const url = new URL(req.url, base);
      const path = url.pathname;
      const method = req.method;
      // A QR or chat link opens the public entry page as a new document.
      const entryPage = path === '/' && method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document';
      if (req.headers['sec-fetch-site'] === 'cross-site' && !entryPage) throw new HttpError(403, 'ORIGIN_NOT_ALLOWED', 'Cross-site requests are blocked.');
      if (method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
      if (path === '/api/health' && method === 'GET') { json(res, 200, { name: PRODUCT_NAME, version: VERSION, protocol: 1 }); return; }
      if (path === '/api/discovery' && method === 'GET') {
        json(res, 200, discovery.list(base.origin, req.socket.remoteAddress)); return;
      }
      if (path === '/api/pair' && method === 'POST') {
        const address = req.socket.remoteAddress || 'unknown';
        const now = Date.now();
        let attempt = pairAttempts.get(address);
        if (!attempt || now - attempt.start > 60000) { attempt = { start: now, count: 0 }; pairAttempts.set(address, attempt); }
        if (++attempt.count > 8) throw new HttpError(429, 'PAIR_RATE_LIMIT', 'Too many attempts. Wait a minute before trying again.');
        const input = await body(req);
        const needsCode = store.pairingRequired || !network.isLocalPeer(address);
        if (needsCode && input.code === undefined) throw new HttpError(401, 'PAIR_CODE_REQUIRED', 'Enter the pairing code shown on the computer.');
        if (needsCode || input.code !== undefined) {
          if (Date.parse(pairing.expiresAt) <= Date.now() || !secureEqual(input.code, pairing.code)) throw new HttpError(401, 'INVALID_PAIR_CODE', 'That pairing code is incorrect or expired.');
          rotatePairing();
        }
        const name = input.name === undefined ? deviceName(req.headers['user-agent'], input.capabilities) : input.name;
        const result = await store.addDevice({ ...input, name });
        res.setHeader('Set-Cookie', cookieValue('tb_device', result.token, isTLS, temporary));
        json(res, 201, temporary ? { ...result, temporary } : result); return;
      }

      if (path.startsWith('/api/')) {
        const auth = credentials(req, config.adminToken, store);
        if (!['GET', 'HEAD'].includes(method)) rateLimit(auth.id, 900);
        if (path === '/api/logout' && method === 'POST') {
          await body(req);
          if (auth.role === 'device') {
            await store.removeDevice(auth.id);
            for (const client of clients) if (client.id === auth.id) client.close();
          }
          res.setHeader('Set-Cookie', ['tb_admin', 'tb_device'].map(name => `${name}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${isTLS ? '; Secure' : ''}`));
          json(res, 200, { ok: true }); return;
        }
        if (path === '/api/state' && method === 'GET') {
          // Refresh cookies after Safari/PWA storage separation or bearer restore.
          const token = req.headers.authorization?.replace(/^Bearer /i, '');
          if (token) res.setHeader('Set-Cookie', cookieValue(auth.role === 'admin' ? 'tb_admin' : 'tb_device', token, isTLS, temporary));
          json(res, 200, { role: auth.role, ...(auth.device ? { device: auth.device } : {}), sessions: store.summaries(), activeSessionId: store.meta.activeSessionId, ...(temporary ? { temporary } : {}) }); return;
        }
        if (path === '/api/events' && method === 'GET') {
          if ([...clients].filter(x => x.id === auth.id).length >= 8 || clients.size >= 64) throw new HttpError(429, 'CONNECTION_LIMIT', 'Too many pages are open. Close any extra tabs.');
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
          res.flushHeaders();
          req.socket.setKeepAlive(true, 30000);
          const client = addEventClient(req, res, auth);
          const after = Number(req.headers['last-event-id'] || 0);
          client.send(': connected\nretry: 1500\n\n');
          if (Number.isSafeInteger(after) && after > 0 && after <= sequence) {
            for (const hint of hints.filter(h => h.eventId > after)) client.send(`id: ${hint.eventId}\nevent: change\ndata: ${JSON.stringify(hint)}\n\n`);
          }
          // Full-state sync is mandatory after reconnect. An explicit id also
          // resets a cached Last-Event-ID when this server process restarted.
          client.send(`id: ${sequence}\nevent: change\ndata: ${JSON.stringify({ type: 'sync', eventId: sequence })}\n\n`);
          return;
        }
        if (path.startsWith('/api/admin/')) {
          admin(auth);
          if (path === '/api/admin/status' && method === 'GET') {
            res.setHeader('Set-Cookie', cookieValue('tb_admin', config.adminToken, isTLS, temporary));
            const networkState = network.report(true);
            json(res, 200, { connections: [...clients].map(x => ({ id: x.id, role: x.role })), devices: store.publicDevices(), pairing: pairingStatus(), urls: networkState.urls, network: networkState, dataDir, version: VERSION, activeSessionId: store.meta.activeSessionId, temporary, atomicCreate: true }); return;
          }
          if (path === '/api/admin/pairing' && (method === 'PATCH' || method === 'POST')) {
            const input = await body(req);
            if (method === 'PATCH') {
              if (typeof input.required !== 'boolean') fail('Use true or false to set the pairing requirement.');
              if (await store.setPairingRequired(input.required)) {
                rotatePairing();
                discovery.announce();
                broadcast({ type: 'pairing.changed' });
              }
            } else {
              rotatePairing();
              broadcast({ type: 'pairing.changed' });
            }
            json(res, 200, pairingStatus()); return;
          }
          if (path === '/api/admin/qr.svg' && method === 'GET') {
            const target = text(url.searchParams.get('url'), 'Connection address', 1024);
            let parsed; try { parsed = new URL(target); } catch { fail('Invalid connection address.'); }
            if (!['http:', 'https:'].includes(parsed.protocol) || !network.allows(parsed.hostname)) fail('The QR code must point to an allowed local address.');
            res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' }); res.end(qrSvg(target)); return;
          }
          const device = path.match(/^\/api\/admin\/devices\/([A-Za-z0-9_-]+)$/);
          if (device && method === 'DELETE') {
            await store.removeDevice(device[1]);
            for (const c of clients) if (c.id === device[1]) c.close();
            json(res, 200, { ok: true }); return;
          }
          if (path === '/api/admin/shutdown' && method === 'POST') {
            if (!local(req.socket.remoteAddress)) throw new HttpError(403, 'LOCAL_ONLY', 'Stop the service from the host computer.');
            await body(req); json(res, 200, { ok: true }); setTimeout(() => close().catch(() => {}), 30).unref(); return;
          }
        }
        if (path === '/api/assets' && method === 'POST') { admin(auth); const asset = await receiveAsset(req); recordWork(); json(res, 201, asset); return; }
        const assetMatch = path.match(/^\/api\/assets\/([A-Za-z0-9_-]{6,80})$/);
        if (assetMatch && (method === 'GET' || method === 'HEAD')) {
          await serveAsset(req, res, assetMatch[1]); return;
        }
        if (path === '/api/sessions' && method === 'GET') { json(res, 200, { sessions: store.summaries() }); return; }
        if (path === '/api/sessions' && method === 'POST') {
          admin(auth); const input = await body(req);
          if (input.activate !== undefined && typeof input.activate !== 'boolean') fail('activate must be true or false.');
          if (input.image !== undefined) {
            if (input.kind !== 'annotate') fail('Background images require an annotation task.');
            const config = object(input.config ?? {}, 'config');
            const asset = await saveAsset(input.image);
            input.config = { ...config, image: asset.url, width: config.width ?? asset.width, height: config.height ?? asset.height };
          }
          await checkAssets(input);
          const session = await store.create(input);
          if (input.activate && session.status === 'open') await store.activate(session.id);
          json(res, 201, { ...session, launch: launchFor(session, base.origin) }); return;
        }
        if (path === '/api/demo' && method === 'POST') {
          admin(auth); const { sample } = await body(req);
          const demo = await store.serial('demo', () => createDemos(sample));
          json(res, 201, { ...demo, launch: launchFor(demo.sessions[0], base.origin) }); return;
        }
        const notePath = path.match(/^\/api\/sessions\/([A-Za-z0-9_-]+)\/notes\/([1-9]\d*)$/);
        if (notePath && method === 'DELETE') {
          const [, id, rawNoteId] = notePath;
          const noteId = number(Number(rawNoteId), 'Note ID', 1, Number.MAX_SAFE_INTEGER);
          json(res, 200, await store.deleteNote(id, noteId, auth.id)); return;
        }
        const match = path.match(/^\/api\/sessions\/([A-Za-z0-9_-]+)(?:\/(activate|draft|events|names|notes|submit|result|export|state|finish))?$/);
        if (match) {
          const [, id, action] = match;
          const session = store.require(id);
          if (!action && method === 'GET') {
            if (auth.role === 'device' && session.status === 'open') recordWork();
            json(res, 200, store.get(id)); return;
          }
          if (!action && method === 'PATCH') { admin(auth); const input = await body(req); await checkAssets(input); json(res, 200, await store.update(id, input)); return; }
          if (action === 'names' && method === 'PATCH') {
            const input = await body(req);
            const keys = Object.keys(input);
            if (!keys.length || keys.some(key => key !== 'title' && key !== 'outputName')) fail('Update the task name or output name.');
            const saved = await store.update(id, input);
            json(res, 200, { id, title: saved.title, outputName: saved.outputName ?? '' }); return;
          }
          if (action === 'activate' && method === 'POST') {
            admin(auth); await body(req);
            const active = await store.activate(id);
            json(res, 200, { ...active, launch: launchFor(active, base.origin) }); return;
          }
          if (action === 'draft' && method === 'PUT') { json(res, 200, await store.draft(id, await body(req), auth.id)); return; }
          if (action === 'state' && method === 'GET') { json(res, 200, store.state(id)); return; }
          if (action === 'state' && method === 'POST') { admin(auth); json(res, 200, await store.updateState(id, await body(req))); return; }
          if (action === 'events' && method === 'POST') { json(res, 201, await store.event(id, await body(req), auth.id)); return; }
          if (action === 'events' && method === 'GET') {
            admin(auth);
            const after = number(Number(url.searchParams.get('after') || 0), 'Event cursor', 0, Number.MAX_SAFE_INTEGER);
            const limit = number(Number(url.searchParams.get('limit') || 100), 'Limit', 1, 200);
            json(res, 200, store.events(id, after, limit)); return;
          }
          if (action === 'notes' && method === 'POST') { json(res, 201, await store.note(id, await body(req, MAX_NOTE_BODY), auth.id)); return; }
          if (action === 'submit' && method === 'POST') { json(res, 200, await store.submit(id, await body(req), auth.id, savePreview)); return; }
          if (action === 'result' && method === 'GET') {
            admin(auth);
            const wait = number(Number(url.searchParams.get('wait') || 0), 'Wait time in seconds', 0, 25);
            if (!wait || store.require(id).status !== 'open') { json(res, 200, store.result(id)); return; }
            if (resultWaiters.size >= 128 || [...resultWaiters].filter(w => w.id === auth.id).length >= 8) throw new HttpError(429, 'WAIT_LIMIT', 'Too many result requests are waiting. Reuse an existing wait.');
            let done = false;
            const waiter = { id: auth.id };
            const cleanup = () => {
              if (done) return false;
              done = true; clearTimeout(timeout); store.off('change', listener); res.off('close', abandon); resultWaiters.delete(waiter); return true;
            };
            const finish = () => { if (cleanup()) json(res, 200, store.result(id)); };
            const listener = event => { if (event.sessionId === id && store.require(id).status !== 'open') finish(); };
            const abandon = () => cleanup();
            const timeout = setTimeout(finish, wait * 1000);
            waiter.close = () => { if (cleanup()) json(res, 503, { error: { code: 'SHUTTING_DOWN', message: 'Side Input is shutting down. Reconnect shortly.' } }); };
            timeout.unref(); resultWaiters.add(waiter); store.on('change', listener); res.once('close', abandon);
            return;
          }
          if (action === 'export' && method === 'POST') { admin(auth); await body(req); json(res, 200, await store.export(id)); return; }
          if (action === 'finish' && method === 'POST') {
            admin(auth); await body(req);
            if (store.require(id).status === 'open') throw new HttpError(409, 'SESSION_OPEN', 'Collect the result or cancel the task before finishing.');
            finishedSessions.add(id);
            const remaining = [...store.sessions.keys()].filter(sessionId => !finishedSessions.has(sessionId)).length;
            json(res, 200, { finished: true, temporary, remaining, closing: temporary && remaining === 0 });
            armIdleTimer(); return;
          }
        }
        throw new HttpError(404, 'NOT_FOUND', 'No such endpoint.');
      }
      if (!['GET', 'HEAD'].includes(method)) throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'This HTTP method is not supported.');
      let filename;
      try { filename = decodeURIComponent(path); } catch { fail('Invalid path encoding.'); }
      if (filename.includes('\0') || filename.includes('\\')) fail('Invalid path.');
      if (filename === '/') filename = '/index.html';
      const location = resolve(PUBLIC, `.${filename}`);
      if (!location.startsWith(PUBLIC + sep) || !MIME[extname(location)]) throw new HttpError(404, 'NOT_FOUND', 'Page not found.');
      let content;
      try { content = await readFile(location); } catch { throw new HttpError(404, 'NOT_FOUND', 'Page not found.'); }
      res.writeHead(200, { 'Content-Type': MIME[extname(location)], 'Content-Length': content.length, 'Cache-Control': 'no-cache' }); res.end(method === 'HEAD' ? undefined : content);
    } catch (error) {
      if (res.headersSent || res.destroyed) { if (!res.destroyed) res.end(); return; }
      if (!req.complete) {
        res.setHeader('Connection', 'close');
        // Discard unread request bytes without resetting the socket before the error reply arrives.
        req.resume();
      }
      const status = error.status || (error.code === 'ENOSPC' ? 507 : 500);
      if (status >= 500 && !options.quiet) process.stderr.write(`[${PRODUCT_NAME}] ${error.stack || error.message}\n`);
      json(res, status, { error: { code: error.status ? error.code : 'SERVER_ERROR', message: error.status ? error.message : error.code === 'ENOSPC' ? 'Disk space is low. The content has not been saved.' : 'The computer could not save the request.', ...(error.details ? { details: error.details } : {}) } });
    }
  }

  async function createDemos(sampleName) {
    if (sampleName === 'pelican-ride') {
      const existing = [...store.sessions.values()].find(session => session.status === 'open' && session.metadata?.demo === sampleName);
      const session = existing ? store.get(existing.id) : await store.create({
        ...await pelicanRideTask(), owner: 'demo', metadata: { demo: sampleName },
      });
      if (!store.meta.activeSessionId || store.require(store.meta.activeSessionId).status !== 'open') await store.activate(session.id);
      return { sessions: [session] };
    }
    if (sampleName !== undefined) fail('Unknown example.');
    const sample = await readFile(join(ROOT, 'examples', 'sample-dashboard.png'));
    const image = await saveAsset({ name: 'sample-dashboard.png', mime: 'image/png', data: sample.toString('base64') });
    const app = await readFile(join(ROOT, 'examples', 'layout-board.html'), 'utf8');
    const templates = [
      { kind: 'annotate', title: 'Mark up an image', instructions: 'Mark areas to change.', config: { image: image.url, width: image.width, height: image.height } },
      { kind: 'sketch', title: 'Sketch an idea', instructions: 'Draw a layout or sketch.', config: { width: 1200, height: 800, background: '#ffffff' } },
      { kind: 'choice', title: 'Choose a layout', instructions: 'Choose an option.', config: { options: [{ id: 'quiet', label: 'Spacious', description: 'Leave more room around the content.' }, { id: 'dense', label: 'Compact', description: 'Show more information at once.' }, { id: 'visual', label: 'Image first', description: 'Give images more space.' }] } },
      { kind: 'controls', title: 'Adjust settings', instructions: '', config: { fields: [{ id: 'speed', label: 'Speed', type: 'range', min: 0.25, max: 3, step: 0.05, value: 1 }, { id: 'population', label: 'Object count', type: 'number', min: 1, max: 500, step: 1, value: 120 }, { id: 'trails', label: 'Show trails', type: 'toggle', value: true }, { id: 'view', label: 'View', type: 'select', options: [{ value: 'overview', label: 'Overview' }, { value: 'detail', label: 'Detail' }], value: 'overview' }, { id: 'step', label: 'Step forward', type: 'button' }] } },
      { kind: 'custom', title: 'Arrange a layout', instructions: 'Drag the cards.', config: { html: app, initialState: {} } },
    ];
    const sessions = [];
    for (const template of templates) {
      const previous = [...store.sessions.values()].find(s => s.status === 'open' && s.metadata?.demo === template.kind);
      sessions.push(previous ? store.get(previous.id) : await store.create({ ...template, owner: 'demo', metadata: { demo: template.kind } }));
    }
    if (!store.meta.activeSessionId || store.require(store.meta.activeSessionId).status !== 'open') await store.activate(sessions[0].id);
    return { sessions };
  }

  let cleanupTimer, networkTimer, closePromise;
  function close() {
    if (closePromise) return closePromise;
    closePromise = (async () => {
      closing = true;
      clearInterval(cleanupTimer); clearInterval(networkTimer); clearTimeout(idleTimer);
      discovery.close();
      for (const client of clients) client.close();
      for (const waiter of resultWaiters) waiter.close();
      if (server?.listening) {
        await new Promise(resolveClose => {
          const force = setTimeout(() => server.closeAllConnections(), 1500); force.unref();
          server.close(() => { clearTimeout(force); resolveClose(); });
          server.closeIdleConnections();
        });
      }
      await Promise.allSettled([...pendingRequests]);
      try { await store.flush(); }
      finally {
        store.removeListener('change', broadcast);
        try { const runtime = JSON.parse(await readFile(join(dataDir, 'runtime.json'), 'utf8')); if (runtime.pid === process.pid && runtime.port === port) await unlink(join(dataDir, 'runtime.json')); } catch {}
        await releaseLock();
        if (temporary) await removeTemporaryRun(dataDir);
      }
    })();
    return closePromise;
  }
  try {
    const handler = (req, res) => {
      const pending = request(req, res);
      pendingRequests.add(pending);
      pending.finally(() => pendingRequests.delete(pending)).catch(() => {});
    };
    server = isTLS ? https.createServer({ cert: await readFile(options.tlsCert), key: await readFile(options.tlsKey) }, handler) : http.createServer(handler);
    server.requestTimeout = 30000;
    server.headersTimeout = 15000;
    server.keepAliveTimeout = 5000;
    server.maxHeadersCount = 100;
    await new Promise((resolveListen, reject) => {
      server.once('error', reject);
      server.listen(port, listenHost, () => { server.removeListener('error', reject); resolveListen(); });
    });
    port = server.address().port;
    network.port = port;
    const loopback = server.address().family === 'IPv6' ? '[::1]' : '127.0.0.1';
    const url = `${scheme}://${loopback}:${port}`;
    await atomicJSON(join(dataDir, 'runtime.json'), { pid: process.pid, url, port, startedAt: new Date().toISOString(), version: VERSION });
    if (!temporary) discovery.start();
    armIdleTimer();
    cleanupTimer = setInterval(() => {
      const now = Date.now();
      for (const [key, value] of pairAttempts) if (now - value.start > 120000) pairAttempts.delete(key);
      for (const [key, value] of rateLimits) if (now - value.start > 120000) rateLimits.delete(key);
    }, 60000);
    cleanupTimer.unref();
    networkTimer = setInterval(() => { if (network.refresh()) broadcast({ type: 'network.changed' }); }, 5000);
    networkTimer.unref();
    return { server, url, port, dataDir, adminToken: config.adminToken, close, store };
  } catch (error) {
    await close();
    if (error.code === 'EADDRINUSE') error.message = `Port ${port} is already in use. Connect to the existing Side Input service or choose another port.`;
    if (error.code === 'EADDRNOTAVAIL') error.message = 'The listen address is unavailable. Check the network or use the default address.';
    throw error;
  }
}
