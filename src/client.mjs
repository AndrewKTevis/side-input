import fs from 'node:fs/promises';
import { openSync, closeSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { DEFAULT_PORT, dataDirFromEnv, readConfig, resolveDataDir } from './config.mjs';
import { imageInfo } from './images.mjs';
import { probeLocalPort, validateListenHost } from './network.mjs';
import { decodeSSE } from './sse.mjs';
import { listTemporaryRuns, processExists, removeAbandonedLaunchFiles, removeEmptyTemporaryRoot, removeTemporaryRun, temporaryRoot, temporaryRoots } from './temporary.mjs';
export { imageInfo } from './images.mjs';

export const CLI_PATH = fileURLToPath(new URL('../bin/side-input.mjs', import.meta.url));
const MAX_IMAGE = 12 * 1024 * 1024;

export class BridgeError extends Error {
  constructor(message, code = 'CLIENT_ERROR', status = 0, details) {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
  }
}

async function readJSON(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return null; throw error; }
}

async function readImage(filename) {
  const absolute = path.resolve(filename);
  const stat = await fs.stat(absolute);
  if (!stat.isFile() || stat.size > MAX_IMAGE) throw new BridgeError('Choose an image up to 12 MiB.', 'INVALID_IMAGE_FILE');
  const buffer = await fs.readFile(absolute);
  return { buffer, name: path.basename(absolute), info: imageInfo(buffer) };
}

function localURL(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.username || url.password) {
    throw new BridgeError('Use localhost or a loopback address for the local service.', 'INVALID_LOCAL_URL');
  }
  return url.origin;
}

async function knownTemporaryRuns(dataDir, port) {
  return (await Promise.all(temporaryRoots(dataDir, port).map(listTemporaryRuns))).flat();
}

export async function discoverServer(options = {}) {
  const dataDir = resolveDataDir(options.dataDir);
  if (options.temporary) {
    for (const run of await knownTemporaryRuns(dataDir, options.port ?? DEFAULT_PORT)) {
      if (!await readJSON(path.join(run, 'runtime.json'))) continue;
      const current = await discoverServer({ ...options, dataDir: run, temporary: false });
      if (current?.status.temporary) return current;
    }
    return null;
  }
  const config = await readConfig(dataDir);
  if (!config) return null;
  const runtime = await readJSON(path.join(dataDir, 'runtime.json'));
  const urls = [];
  if (runtime?.url) {
    try { urls.push(localURL(runtime.url)); } catch { /* Ignore untrusted/stale runtime URLs. */ }
  }
  const fallback = `http://127.0.0.1:${options.port ?? DEFAULT_PORT}`;
  if (!urls.includes(fallback)) urls.push(fallback);
  for (const url of urls) {
    try {
      const response = await fetch(`${url}/api/admin/status`, {
        headers: { Authorization: `Bearer ${config.adminToken}` },
        redirect: 'error', signal: AbortSignal.timeout(1000),
      });
      if (!response.ok) continue;
      const status = await response.json();
      if (status.version && Array.isArray(status.devices) && status.dataDir && path.resolve(status.dataDir) === path.resolve(dataDir)) {
        return { url, dataDir, token: config.adminToken, status, runtime };
      }
    } catch { /* The service may not yet be listening. */ }
  }
  return null;
}

export async function withStartupLock(dataDir, fn) {
  await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
  const lock = path.join(dataDir, '.startup-lock');
  const nonce = randomBytes(16).toString('hex');
  const temporary = `${lock}.${process.pid}.${nonce}.tmp`;
  const deadline = Date.now() + 20000;
  let acquired = false;
  const entry = JSON.stringify({ pid: process.pid, nonce, createdAt: Date.now() });
  const writeLock = () => fs.writeFile(temporary, entry, { flag: 'wx', mode: 0o600 });
  try { await writeLock(); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
    await writeLock();
  }
  try {
    while (!acquired) {
      try { await fs.link(temporary, lock); acquired = true; }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const raw = await fs.readFile(lock, 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; });
        if (raw === null) continue;
        let owner;
        try { owner = JSON.parse(raw); } catch {}
        if (!owner || !Number.isSafeInteger(owner.pid) || typeof owner.nonce !== 'string') throw new BridgeError('Invalid startup lock. Confirm the service is stopped before repairing .startup-lock.', 'INVALID_STARTUP_LOCK');
        if (!processExists(owner.pid)) {
          const current = await readJSON(lock);
          if (current?.nonce === owner.nonce) await fs.unlink(lock).catch(error => { if (error.code !== 'ENOENT') throw error; });
          continue;
        }
        if (Date.now() >= deadline) throw new BridgeError('Side Input is starting in another process. Try again shortly.', 'STARTUP_BUSY');
        await delay(120);
      }
    }
    await fs.unlink(temporary);
    return await fn();
  } finally {
    await fs.unlink(temporary).catch(() => {});
    if (acquired) {
      const current = await readJSON(lock);
      if (current?.nonce === nonce) await fs.unlink(lock).catch(() => {});
    }
  }
}

async function waitForTemporaryRun(options, dataDir, port) {
  const deadline = Date.now() + 4000;
  while (true) {
    const found = await discoverServer(options);
    if (found) return found;
    let previousRun = false;
    for (const old of await knownTemporaryRuns(dataDir, port)) {
      const lock = await readJSON(path.join(old, '.server-lock'));
      if (processExists(lock?.pid)) { previousRun = true; continue; }
      const info = await fs.stat(old).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
      if (info && (lock || Date.now() - info.mtimeMs > 20000)) await removeTemporaryRun(old);
    }
    if (!previousRun) return null;
    if (Date.now() >= deadline) throw new BridgeError('The previous Side Input service is stopping. Try again shortly.', 'STARTUP_BUSY');
    await delay(75);
  }
}

async function launchBackground(options, dataDir) {
  const args = [CLI_PATH, 'serve', '--data-dir', dataDir, '--port', String(options.port ?? DEFAULT_PORT), '--host', options.host ?? '0.0.0.0', '--quiet'];
  if (options.temporary) args.push('--temporary');
  if (options.tlsCert) args.push('--tls-cert', path.resolve(options.tlsCert));
  if (options.tlsKey) args.push('--tls-key', path.resolve(options.tlsKey));
  for (const host of options.allowedHosts ?? []) args.push('--allow-host', host);
  let fd, logPath;
  if (!options.temporary) {
    logPath = path.join(dataDir, 'server.log');
    const logStat = await fs.stat(logPath).catch(() => null);
    if (logStat?.size > 2 * 1024 * 1024) {
      await fs.rm(`${logPath}.1`, { force: true });
      await fs.rename(logPath, `${logPath}.1`);
    }
    fd = openSync(logPath, 'a', 0o600);
  }
  let child;
  try {
    child = spawn(process.execPath, args, { detached: true, windowsHide: true, stdio: fd === undefined ? 'ignore' : ['ignore', fd, fd], cwd: path.dirname(CLI_PATH) });
  } finally { if (fd !== undefined) closeSync(fd); }
  let spawnError;
  let exited = false;
  child.once('error', error => { spawnError = error; });
  child.once('exit', () => { exited = true; });
  child.unref();
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (spawnError) throw new BridgeError(`Could not start Node. ${spawnError.message}`, 'START_FAILED');
    const active = await discoverServer(options);
    if (active) return active;
    if (exited) break;
    await delay(150);
  }
  if (options.temporary && !exited && child.pid) {
    child.kill();
    await Promise.race([new Promise(resolve => child.once('exit', resolve)), delay(1000)]);
  }
  throw new BridgeError(logPath ? `Could not start Side Input. Check the port and ${logPath}.` : 'Could not start the temporary service. Check the port and listen settings.', 'START_FAILED');
}

export async function ensureServer(options = {}) {
  validateListenHost(options.host ?? '0.0.0.0');
  const existing = await discoverServer(options);
  if (existing) return existing;
  const dataDir = resolveDataDir(options.dataDir);
  const requestedPort = options.port ?? DEFAULT_PORT;
  const root = options.temporary ? temporaryRoot(dataDir, requestedPort) : dataDir;
  try {
    return await withStartupLock(root, async () => {
      if (options.temporary) await removeAbandonedLaunchFiles(root);
      const found = options.temporary ? await waitForTemporaryRun(options, dataDir, requestedPort) : await discoverServer(options);
      if (found) return found;
      const localHost = ['::', '::1'].includes(options.host) ? '::1' : '127.0.0.1';
      const portState = await probeLocalPort(requestedPort, { host: localHost });
      if (portState.state === 'reachable') throw new BridgeError(`Port ${requestedPort} is already in use. Connect to the existing service or choose another port.`, 'PORT_IN_USE');
      const run = options.temporary ? await fs.mkdtemp(path.join(root, 'run-')) : dataDir;
      try { return await launchBackground(options, run); }
      catch (error) {
        if (options.temporary) {
          const lock = await readJSON(path.join(run, '.server-lock'));
          if (!processExists(lock?.pid)) await removeTemporaryRun(run);
        }
        throw error;
      }
    });
  } finally {
    if (options.temporary) await removeEmptyTemporaryRoot(root);
  }
}

export class SideInputClient {
  constructor(options = {}) {
    this.options = { ...options, temporary: options.temporary ?? !(options.dataDir || dataDirFromEnv()) };
    this.firstSessions = new Map();
    this.explicitConnection = Boolean(options.url && options.token);
    this.connection = options.url && options.token ? { url: localURL(options.url), token: options.token, dataDir: options.dataDir } : null;
  }

  async connect({ start = true } = {}) {
    if (!this.connection) {
      if (start) this.connecting ??= ensureServer(this.options).finally(() => { this.connecting = null; });
      const connection = await (this.connecting ?? discoverServer(this.options));
      this.connection ??= connection;
    }
    if (!this.connection) throw new BridgeError('Side Input is stopped.', 'NOT_RUNNING');
    return this;
  }

  async _fetch(route, init = {}, { start = !this.options.temporary, replayable = false } = {}) {
    if (!route.startsWith('/api/') || route.startsWith('//')) throw new BridgeError('The request path must start with /api/.', 'INVALID_ROUTE');
    await this.connect({ start });
    init.signal?.throwIfAborted();
    const perform = connection => {
      const headers = new Headers(init.headers);
      headers.set('Authorization', `Bearer ${connection.token}`);
      return fetch(`${connection.url}${route}`, { ...init, headers, redirect: 'error' });
    };
    const previous = this.connection;
    let response;
    try { response = await perform(previous); }
    catch (error) {
      const causes = error.cause?.errors ?? [error.cause];
      const safeToRetry = causes.length > 0 && causes.every(cause => cause?.code === 'ECONNREFUSED'
        || (replayable && ['ECONNRESET', 'UND_ERR_SOCKET'].includes(cause?.code)));
      // A socket reset is replayed only for a creation with a stable request ID.
      if (this.explicitConnection || init.signal?.aborted || !safeToRetry) throw error;
      if (this.connection === previous) this.connection = null;
      await this.connect({ start });
      init.signal?.throwIfAborted();
      return perform(this.connection);
    }
    if (response.status === 401 && this.options.temporary && !this.explicitConnection) {
      const current = await discoverServer(this.options);
      if (current && current.token !== previous.token) {
        await response.body?.cancel().catch(() => {});
        this.connection = current;
        init.signal?.throwIfAborted();
        return perform(current);
      }
    }
    if (response.status === 503 && start && this.options.temporary && !this.explicitConnection) {
      const detail = await response.clone().json().catch(() => null);
      // The retiring service rejects the request before it reads or applies it.
      if (detail?.error?.code === 'SHUTTING_DOWN') {
        await response.body?.cancel().catch(() => {});
        if (this.connection === previous) this.connection = null;
        await this.connect({ start });
        init.signal?.throwIfAborted();
        return perform(this.connection);
      }
    }
    return response;
  }

  async request(route, { method = 'GET', body, rawBody, headers = {}, signal, timeout = 30000, binary = false, start = !this.options.temporary } = {}) {
    if (body !== undefined && rawBody !== undefined) throw new BridgeError('Use either body or rawBody.', 'INVALID_ARGUMENT');
    const abort = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout);
    const response = await this._fetch(route, {
      method,
      headers: { ...headers, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body)), signal: abort,
    }, { start, replayable: this.options.temporary && route === '/api/sessions' && method === 'POST' && !!body?.requestId });
    if (response.status === 304 && binary) return { notModified: true, etag: response.headers.get('etag') };
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      throw new BridgeError(detail.error?.message ?? `The service returned HTTP ${response.status}`, detail.error?.code ?? 'HTTP_ERROR', response.status, detail.error?.details);
    }
    if (binary) return { buffer: Buffer.from(await response.arrayBuffer()), mime: response.headers.get('content-type')?.split(';')[0], etag: response.headers.get('etag') };
    return response.status === 204 ? null : response.json();
  }

  async status(options = {}) {
    const status = await this.request('/api/admin/status', { start: !this.options.temporary, ...options });
    const pairingUrls = (status.urls ?? []).map(url => status.pairing.required === undefined
      ? `${url.replace(/\/$/, '')}/#pair=${status.pairing.code}`
      : new URL('/', url).href);
    return { ...status, desktopUrl: this.connection.url, pairingUrls };
  }
  async rotatePairing(options) { return this.request('/api/admin/pairing', { start: !this.options.temporary, ...options, method: 'POST', body: {} }); }
  async uploadImage(filename, options = {}) {
    const image = await readImage(filename);
    return { ...await this.#uploadImage(image, options), ...image.info };
  }
  async #uploadImage({ buffer, name, info }, options) {
    return this.request('/api/assets', { start: true, ...options, method: 'POST', rawBody: buffer, headers: { 'Content-Type': info.mime, 'X-Asset-Name': encodeURIComponent(name) } });
  }
  async create(input, options = {}) {
    const { imagePath, htmlPath, activate = true, ...rest } = input;
    const payload = { ...rest, config: { ...(rest.config ?? {}) } };
    let image;
    if (imagePath) {
      if (rest.kind !== 'annotate') throw new BridgeError('imagePath requires an annotation task.', 'INVALID_ARGUMENT');
      image = await readImage(imagePath);
      payload.config.width ??= image.info.width;
      payload.config.height ??= image.info.height;
    }
    if (htmlPath) {
      if (rest.kind !== 'custom') throw new BridgeError('htmlPath requires a custom task.', 'INVALID_ARGUMENT');
      const stat = await fs.stat(htmlPath);
      if (!stat.isFile() || stat.size > 1024 * 1024) throw new BridgeError('Choose one HTML file up to 1 MiB.', 'INVALID_HTML_FILE');
      payload.config.html = await fs.readFile(htmlPath, 'utf8');
    }
    options.signal?.throwIfAborted();
    if (this.options.temporary && !this.explicitConnection && options.start !== false) await this.connect();
    const atomicCreate = this.connection?.status?.atomicCreate === true;
    if (atomicCreate) {
      payload.activate = activate;
      if (payload.requestId === undefined) payload.requestId = randomBytes(16).toString('hex');
    }
    if (image) {
      if (atomicCreate) payload.image = { name: image.name, mime: image.info.mime, data: image.buffer.toString('base64') };
      else payload.config.image = (await this.#uploadImage(image, options)).url;
    }
    const session = await this.request('/api/sessions', { start: true, ...options, method: 'POST', body: payload });
    if (!atomicCreate && activate && session.status === 'open') await this.activate(session.id, options);
    if (session.owner && session.launch) {
      if (!this.firstSessions.has(session.owner)) this.firstSessions.set(session.owner, session.id);
      session.launch.firstUse &&= this.firstSessions.get(session.owner) === session.id;
    }
    return session;
  }
  async list(options) { return this.request('/api/sessions', options); }
  async get(id, options) { return this.request(`/api/sessions/${encodeURIComponent(id)}`, options); }
  async update(id, changes, options) { return this.request(`/api/sessions/${encodeURIComponent(id)}`, { ...options, method: 'PATCH', body: changes }); }
  async updateState(id, state, options) { return this.request(`/api/sessions/${encodeURIComponent(id)}/state`, { ...options, method: 'POST', body: { state } }); }
  async getState(id, options) { return this.request(`/api/sessions/${encodeURIComponent(id)}/state`, options); }
  async activate(id, options) { return this.request(`/api/sessions/${encodeURIComponent(id)}/activate`, { ...options, method: 'POST', body: {} }); }
  async result(id, { wait = 0, ...options } = {}) {
    if (!Number.isInteger(wait) || wait < 0 || wait > 25) throw new BridgeError('wait must be an integer from 0 to 25.', 'INVALID_ARGUMENT');
    return this.request(`/api/sessions/${encodeURIComponent(id)}/result?wait=${wait}`, { timeout: (wait + 5) * 1000, ...options });
  }
  async events(id, { after = 0, limit = 100, ...options } = {}) { return this.request(`/api/sessions/${encodeURIComponent(id)}/events?after=${encodeURIComponent(after)}&limit=${encodeURIComponent(limit)}`, options); }
  async note(id, text, options) { return this.request(`/api/sessions/${encodeURIComponent(id)}/notes`, { ...options, method: 'POST', body: { text, clientTime: Date.now(), eventId: crypto.randomUUID() } }); }
  async deleteNote(id, noteId, options) { return this.request(`/api/sessions/${encodeURIComponent(id)}/notes/${encodeURIComponent(noteId)}`, { ...options, method: 'DELETE' }); }
  async export(id, options) { return this.request(`/api/sessions/${encodeURIComponent(id)}/export`, { ...options, method: 'POST', body: {} }); }
  async finish(id, options) {
    try { return await this.request(`/api/sessions/${encodeURIComponent(id)}/finish`, { ...options, start: false, method: 'POST', body: {} }); }
    catch (error) {
      if (this.options.temporary && error.code === 'NOT_RUNNING') return { finished: true, temporary: true, alreadyClosed: true };
      throw error;
    }
  }
  async demo(options) { return this.request('/api/demo', { start: true, ...options, method: 'POST', body: {} }); }

  /** One connection, bounded frame/idle time. Callers explicitly own reconnection. */
  async *changes({ signal, lastEventId, idleTimeout = 45000 } = {}) {
    if (!Number.isFinite(idleTimeout) || idleTimeout < 1000 || idleTimeout > 300000) throw new BridgeError('idleTimeout must be between 1,000 and 300,000 milliseconds.', 'INVALID_ARGUMENT');
    if (lastEventId !== undefined && !/^\d+$/.test(String(lastEventId))) throw new BridgeError('The event cursor must be a nonnegative integer.', 'INVALID_ARGUMENT');
    signal?.throwIfAborted();
    const connection = new AbortController();
    // Keep ownership of the fetch signal while reading an idle response body.
    const forwardAbort = () => connection.abort(signal.reason);
    signal?.addEventListener('abort', forwardAbort, { once: true });
    let timer = setTimeout(() => connection.abort(new Error('The event connection timed out.')), 10000);
    timer.unref?.();
    let response;
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(() => connection.abort(new Error('The event stream stopped responding. Reconnect and read the current state.')), idleTimeout);
      timer.unref?.();
    };
    try {
      response = await this._fetch('/api/events', { headers: { Accept: 'text/event-stream', ...(lastEventId === undefined ? {} : { 'Last-Event-ID': String(lastEventId) }) }, signal: connection.signal });
      if (!response.ok || !response.body) throw new BridgeError(`Event stream failed with HTTP ${response.status}`, 'EVENTS_FAILED', response.status);
      reset();
      for await (const frame of decodeSSE(response.body, { onChunk: reset, signal: connection.signal })) {
        if (frame.event !== 'change' && frame.event !== 'message') continue;
        let data;
        try { data = JSON.parse(frame.data); } catch { throw new BridgeError('The service sent invalid event data.', 'INVALID_EVENT'); }
        yield data;
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', forwardAbort);
      connection.abort();
      await response?.body?.cancel().catch(() => {});
    }
  }
}
