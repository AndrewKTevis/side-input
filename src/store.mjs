import { EventEmitter } from 'node:events';
import { mkdir, readFile, readdir, copyFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { atomicJSON } from './config.mjs';
import { HttpError, fail, text, object, jsonData, assetUrl, validateSession, validateConfig, validateFeedback, validateEvent, validateOutputName, validateUI, validateValues } from './validation.mjs';

const iso = () => new Date().toISOString();
const clone = value => structuredClone(value);
export const tokenHash = value => createHash('sha256').update(value).digest('hex');
const EVENT_LIMIT = 512;
const EVENT_RECEIPT_LIMIT = 2048;
const DRAFT_RECEIPT_LIMIT = 64;

// Object key order is not part of an operation's meaning. Keep receipt hashes
// independent of JSON serialization order and omit undefined optional fields.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => [key, canonical(value[key])]));
  return value;
}
const digest = value => tokenHash(JSON.stringify(canonical(value)));
function sameOperation(actual, expected) {
  if (actual !== expected) throw new HttpError(409, 'IDEMPOTENCY_CONFLICT', 'This request ID was used for different content. Retry with the original content or use a new ID.');
}
function requestId(value, label) {
  if (value === undefined) return undefined;
  const id = text(value, label, 160);
  if (!id.trim()) fail(`${label} is required.`);
  return id;
}
const validDate = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const counter = value => Number.isSafeInteger(value) && value >= 0;
const storedId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value);
const validHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function stored(condition, message) { if (!condition) throw new Error(message); }

function validateStoredMeta(meta) {
  object(meta, 'Device records');
  stored(meta.version === 1 && Array.isArray(meta.devices) && meta.devices.length <= 32, 'Invalid device record structure or version');
  stored(meta.activeSessionId === null || storedId(meta.activeSessionId), 'Invalid active task ID');
  stored(meta.pairingRequired === undefined || typeof meta.pairingRequired === 'boolean', 'Invalid pairing settings');
  const ids = new Set(), hashes = new Set();
  for (const device of meta.devices) {
    object(device, 'Device');
    stored(storedId(device.id) && !ids.has(device.id) && validHash(device.tokenHash) && !hashes.has(device.tokenHash), 'Invalid or duplicate device ID or token hash');
    text(device.name, 'Device name', 100);
    stored(validDate(device.createdAt), 'Invalid device timestamp');
    object(device.capabilities, 'Device capabilities');
    ids.add(device.id); hashes.add(device.tokenHash);
  }
}

function validateStoredSession(s, filename) {
  object(s, 'Task');
  stored(storedId(s.id) && `${s.id}.json` === filename, 'The task ID does not match its filename');
  // Normalize the former optional note media fields without changing text or cursors.
  if (s.ui?.panel && typeof s.ui.panel === 'object') {
    delete s.ui.panel.audio;
    delete s.ui.panel.attachAudio;
  }
  const definition = validateSession(s);
  for (const key of Object.keys(definition)) stored(Object.hasOwn(s, key) && digest(s[key]) === digest(definition[key]), `Invalid or missing task field ${key}`);
  stored(['open', 'completed', 'cancelled'].includes(s.status), 'Invalid task status');
  stored(counter(s.revision) && s.revision > 0 && counter(s.stateVersion ?? 0) && counter(s.draftVersion ?? 0) && counter(s.uiVersion ?? 0), 'Invalid task version');
  stored(validDate(s.createdAt) && validDate(s.updatedAt), 'Invalid task timestamp');
  stored(Array.isArray(s.events) && s.events.length <= EVENT_LIMIT && counter(s.eventCursor), 'Invalid event records');
  stored(counter(s.notesVersion ?? 0) && (s.notesVersion ?? 0) <= s.eventCursor, 'Invalid note version');
  stored(Array.isArray(s.notes) && s.notes.length <= 200, 'Invalid note records');
  let lastId = 0;
  for (const event of s.events) {
    object(event, 'Event');
    stored(counter(event.id) && event.id > lastId && event.id <= s.eventCursor && validDate(event.serverTime) && storedId(event.deviceId), 'Invalid event order or source');
    text(event.type, 'Event type', 100); jsonData(event.data, 64 * 1024);
    if (event.type === 'note' && typeof event.data?.text === 'string' && validHash(event.data.audio?.sha256)) delete event.data.audio;
    lastId = event.id;
  }
  stored(lastId === s.eventCursor, 'The event cursor does not match the records');
  for (const note of s.notes) {
    object(note, 'Note'); text(note.text, 'Note', 8000);
    if (note.data?.values !== undefined) jsonData(object(note.data.values), 64 * 1024);
    if (note.fieldLabels !== undefined) jsonData(object(note.fieldLabels), 8192);
    if (note.audioId !== undefined) {
      delete note.audioId;
      if (note.data && typeof note.data === 'object') delete note.data.audio;
    }
    stored(counter(note.id) && note.id > 0 && note.id <= s.eventCursor && validDate(note.serverTime) && storedId(note.deviceId), 'Invalid note source');
  }
  stored(s.draft === null || (s.draft && typeof s.draft === 'object'), 'Invalid draft');
  if (s.draft) {
    validateFeedback(s, s.draft.data, true);
    stored(validDate(s.draft.savedAt) && storedId(s.draft.deviceId), 'Invalid draft source');
  }
  stored(s.status === 'completed' ? !!s.result && !s.draft : s.result === null, 'The result does not match the task status');
  if (s.result) {
    validateFeedback(s, s.result.data);
    stored(!!requestId(s.result.submissionId, 'Submission ID'), 'Missing submission ID');
    stored(validDate(s.result.submittedAt) && storedId(s.result.deviceId), 'Invalid submission source');
    assetUrl(s.result.previewUrl);
    if (s.result.outputName !== undefined) stored(s.result.outputName === (s.outputName || s.title), 'Invalid result output name');
  }
  if (s.eventReceipts !== undefined) {
    stored(Array.isArray(s.eventReceipts) && s.eventReceipts.length <= EVENT_RECEIPT_LIMIT, 'Invalid event receipts');
    for (const receipt of s.eventReceipts) {
      object(receipt, 'Event receipt'); object(receipt.record, 'Event receipt');
      stored(validHash(receipt.payloadHash) && storedId(receipt.record.deviceId) && counter(receipt.record.id) && receipt.record.id > 0 && receipt.record.id <= s.eventCursor, 'Invalid event receipt fields');
      stored(!!requestId(receipt.record.eventId, 'Event ID') && validDate(receipt.record.serverTime), 'Event receipt lacks an ID or timestamp');
    }
  }
  if (s.draftReceipts !== undefined) {
    stored(Array.isArray(s.draftReceipts) && s.draftReceipts.length <= DRAFT_RECEIPT_LIMIT, 'Invalid draft receipts');
    for (const receipt of s.draftReceipts) {
      object(receipt, 'Draft receipt'); object(receipt.ack, 'Draft receipt');
      stored(!!requestId(receipt.saveId, 'Save ID'), 'Draft receipt lacks an ID');
      stored(validHash(receipt.payloadHash) && storedId(receipt.deviceId) && validDate(receipt.ack.savedAt) && counter(receipt.ack.draftVersion) && receipt.ack.draftVersion > 0 && receipt.ack.draftVersion <= (s.draftVersion || 0) && counter(receipt.ack.revision) && receipt.ack.revision > 0 && receipt.ack.revision <= s.revision, 'Invalid draft receipt fields');
    }
  }
  for (const key of ['createPayloadHash', 'submissionPayloadHash']) if (s[key] !== undefined) stored(validHash(s[key]), 'Invalid request receipt hash');
}

export class Store extends EventEmitter {
  constructor(dataDir) {
    super();
    this.dataDir = dataDir;
    this.sessions = new Map();
    this.meta = { version: 1, devices: [], activeSessionId: null };
    this.queues = new Map();
    this.setMaxListeners(100);
  }

  async init() {
    await Promise.all(['sessions', 'assets', 'exports'].map(dir => mkdir(join(this.dataDir, dir), { recursive: true, mode: 0o700 })));
    try { this.meta = JSON.parse(await readFile(join(this.dataDir, 'state.json'), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw new Error(`Could not read the device records. Original data was left in place. ${error.message}`); }
    try { validateStoredMeta(this.meta); }
    catch (error) { throw new Error(`Invalid device records. Original data was left in place. ${error.message}`); }
    for (const file of await readdir(join(this.dataDir, 'sessions'))) {
      if (!/^[a-zA-Z0-9_-]+\.json$/.test(file)) continue;
      try {
        const value = JSON.parse(await readFile(join(this.dataDir, 'sessions', file), 'utf8'));
        validateStoredSession(value, file);
        this.sessions.set(value.id, value);
      } catch (error) { throw new Error(`Could not read task ${file}. Restore the file before restarting. ${error.message}`); }
    }
    return this;
  }

  serial(key, fn) {
    const previous = this.queues.get(key) || Promise.resolve();
    const next = previous.catch(() => {}).then(fn);
    this.queues.set(key, next);
    next.finally(() => { if (this.queues.get(key) === next) this.queues.delete(key); }).catch(() => {});
    return next;
  }
  async flush() { await Promise.all([...this.queues.values()].map(x => x.catch(() => {}))); }
  changed(type, session) { this.emit('change', { type, ...(session ? { sessionId: session.id, revision: session.revision, stateVersion: session.stateVersion || 0 } : {}) }); }

  require(id) {
    const session = this.sessions.get(id);
    if (!session) throw new HttpError(404, 'NOT_FOUND', 'No such task.');
    return session;
  }
  get(id) {
    const { events, eventReceipts, draftReceipts, createRequestId, createPayloadHash, submissionPayloadHash, ...session } = this.require(id);
    return clone(session);
  }
  summaries() {
    return [...this.sessions.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(s => ({
      id: s.id, kind: s.kind, title: s.title, ...(s.outputName ? { outputName: s.outputName } : {}), instructions: s.instructions, owner: s.owner,
      status: s.status, revision: s.revision, createdAt: s.createdAt, updatedAt: s.updatedAt,
      resultAvailable: !!s.result, hasDraft: !!s.draft, noteCount: s.notes.length, stateVersion: s.stateVersion || 0, draftVersion: s.draftVersion || 0,
      ...(s.notesVersion ? { notesVersion: s.notesVersion } : {}),
      ...(s.uiVersion ? { uiVersion: s.uiVersion } : {}),
    }));
  }
  async edit(id, change, type = 'session.updated') {
    return this.serial(id, async () => {
      const current = this.require(id);
      const next = clone(current);
      const value = await change(next);
      if (value?.unchanged) return this.get(id);
      next.updatedAt = iso();
      await atomicJSON(join(this.dataDir, 'sessions', `${id}.json`), next);
      this.sessions.set(id, next);
      this.changed(type, next);
      return this.get(id);
    });
  }
  open(session, revision) {
    if (session.status !== 'open') throw new HttpError(409, 'SESSION_CLOSED', 'This task has ended. Create a new task to continue.');
    if (revision !== session.revision) throw new HttpError(409, 'REVISION_MISMATCH', 'The task was updated. Open the latest version before trying again.', { currentRevision: session.revision });
  }
  checkDraftVersion(session, expected) {
    if (expected === undefined) return; // Existing agent integrations may intentionally submit a full replacement.
    if (!Number.isSafeInteger(expected) || expected < 0) fail('baseDraftVersion must be a nonnegative integer.');
    if (expected !== (session.draftVersion || 0)) throw new HttpError(409, 'DRAFT_CONFLICT', 'Another device saved a newer draft. Open the latest version to continue.', { currentDraftVersion: session.draftVersion || 0 });
  }

  async create(input) {
    const validated = validateSession(input);
    const operationId = requestId(input.requestId, 'requestId');
    const payloadHash = operationId ? digest(validated) : undefined;
    return this.serial('__create', async () => {
      if (operationId) {
        const existing = [...this.sessions.values()].find(s => s.owner === validated.owner && s.createRequestId === operationId);
        if (existing) {
          sameOperation(existing.createPayloadHash || digest(validateSession(existing)), payloadHash);
          return this.get(existing.id);
        }
      }
      if (this.sessions.size >= 1000) throw new HttpError(409, 'SESSION_LIMIT', 'The service has 1,000 tasks. Export and archive older tasks before continuing.');
      const session = { ...validated, id: `s_${randomUUID()}`, status: 'open', revision: 1,
        createdAt: iso(), updatedAt: iso(), draft: null, result: null, notes: [], events: [], eventCursor: 0, stateVersion: 0, draftVersion: 0,
        ...(validated.ui ? { uiVersion: 1 } : {}),
        ...(operationId ? { createRequestId: operationId, createPayloadHash: payloadHash } : {}), };
      await atomicJSON(join(this.dataDir, 'sessions', `${session.id}.json`), session);
      this.sessions.set(session.id, session);
      this.changed('session.created', session);
      return this.get(session.id);
    });
  }

  async update(id, input) {
    object(input);
    return this.edit(id, s => {
      if (s.status !== 'open') throw new HttpError(409, 'SESSION_CLOSED', 'This task has ended. Create a new task for the next round.');
      if (input.title !== undefined) {
        s.title = text(input.title, 'Task name', 160).trim();
        if (!s.title) fail('A task name is required.');
      }
      if (input.outputName !== undefined) {
        const name = validateOutputName(input.outputName);
        if (name) s.outputName = name;
        else delete s.outputName;
      }
      if (input.instructions !== undefined) s.instructions = text(input.instructions, 'Instructions', 8000);
      if (input.ui !== undefined) {
        const ui = validateUI(s.kind, input.ui);
        if (digest(ui ?? null) !== digest(s.ui ?? null)) {
          if (ui) s.ui = ui;
          else delete s.ui;
          s.uiVersion = (s.uiVersion || 0) + 1;
        }
      }
      if (input.config !== undefined) {
        const next = validateConfig(s.kind, input.config);
        if (JSON.stringify(next) !== JSON.stringify(s.config)) {
          if (s.draft && input.resetDraft !== true) throw new HttpError(409, 'DRAFT_EXISTS', 'The task has a draft. Open a new task or explicitly set resetDraft.');
          s.config = next;
          s.draft = null;
          s.draftVersion = (s.draftVersion || 0) + 1;
          s.revision += 1;
        }
      }
      if (input.status !== undefined) {
        if (!['open', 'cancelled'].includes(input.status)) fail('Only open tasks can be canceled.');
        s.status = input.status;
      }
    });
  }

  async activate(id) {
    const s = this.require(id);
    if (s.status !== 'open') throw new HttpError(409, 'SESSION_CLOSED', 'Only open tasks can be offered.');
    await this.serial('__meta', async () => {
      const next = { ...this.meta, activeSessionId: id };
      await atomicJSON(join(this.dataDir, 'state.json'), next);
      this.meta = next;
    });
    this.changed('session.activated', s);
    return this.get(id);
  }

  state(id) {
    const s = this.require(id);
    if (s.kind !== 'custom') fail('Only custom pages have live state.');
    return { state: clone(s.config.initialState), stateVersion: s.stateVersion || 0 };
  }
  async updateState(id, input) {
    object(input);
    const value = jsonData(input.state, 256 * 1024);
    await this.edit(id, s => {
      if (s.kind !== 'custom') fail('Only custom pages have live state.');
      if (s.status !== 'open') throw new HttpError(409, 'SESSION_CLOSED', 'This task has ended.');
      s.config.initialState = value;
      s.stateVersion = (s.stateVersion || 0) + 1;
    }, 'state.updated');
    return this.state(id);
  }

  async draft(id, input, deviceId) {
    object(input);
    const saveId = requestId(input.saveId, 'Save ID');
    let ack;
    await this.edit(id, s => {
      const data = validateFeedback(s, input.data, true);
      const payloadHash = saveId ? digest({ revision: input.revision, data }) : undefined;
      const receipt = saveId && (s.draftReceipts || []).find(r => r.saveId === saveId && r.deviceId === deviceId);
      if (receipt) {
        sameOperation(receipt.payloadHash, payloadHash);
        ack = receipt.ack;
        return { unchanged: true };
      }
      this.open(s, input.revision);
      // A response can disappear after a successful write. Recognize an exact
      // retry from the same device without advancing or overwriting its draft.
      if (input.baseDraftVersion !== undefined && input.baseDraftVersion !== (s.draftVersion || 0)
        && s.draft?.deviceId === deviceId && digest(s.draft.data) === digest(data)) {
        ack = { revision: s.revision, savedAt: s.draft.savedAt, draftVersion: s.draftVersion };
        if (!saveId) return { unchanged: true };
      } else {
        this.checkDraftVersion(s, input.baseDraftVersion);
        s.draft = { data, savedAt: iso(), deviceId };
        s.draftVersion = (s.draftVersion || 0) + 1;
        ack = { revision: s.revision, savedAt: s.draft.savedAt, draftVersion: s.draftVersion };
      }
      if (saveId) {
        s.draftReceipts ||= [];
        s.draftReceipts.push({ saveId, deviceId, payloadHash, ack });
        if (s.draftReceipts.length > DRAFT_RECEIPT_LIMIT) s.draftReceipts.splice(0, s.draftReceipts.length - DRAFT_RECEIPT_LIMIT);
      }
    }, 'draft.saved');
    return clone(ack);
  }

  replayEvent(s, event, deviceId) {
    if (!event.eventId) return null;
    const payloadHash = digest({ type: event.type, data: event.data });
    const receipt = (s.eventReceipts || []).find(r => r.record.eventId === event.eventId && r.record.deviceId === deviceId);
    if (receipt) {
      sameOperation(receipt.payloadHash, payloadHash);
      return { ...receipt.record, data: clone(event.data) };
    }
    // Existing 0.1 sessions have no separate receipts. Their retained event log
    // still provides exact retries without rewriting or migrating user files.
    const existing = s.events.find(e => e.eventId === event.eventId && e.deviceId === deviceId);
    if (existing) {
      sameOperation(digest({ type: existing.type, data: existing.data }), payloadHash);
      return clone(existing);
    }
    return null;
  }

  appendEvent(s, event, deviceId) {
    const existing = this.replayEvent(s, event, deviceId);
    if (existing) return existing;
    const record = { ...event, id: ++s.eventCursor, serverTime: iso(), deviceId };
    s.events.push(record);
    if (s.events.length > EVENT_LIMIT) s.events.splice(0, s.events.length - EVENT_LIMIT);
    if (event.eventId) {
      s.eventReceipts ||= [];
      const { data, ...metadata } = record;
      s.eventReceipts.push({ record: metadata, payloadHash: digest({ type: event.type, data }) });
      if (s.eventReceipts.length > EVENT_RECEIPT_LIMIT) s.eventReceipts.splice(0, s.eventReceipts.length - EVENT_RECEIPT_LIMIT);
    }
    return record;
  }

  async event(id, input, deviceId) {
    let record;
    await this.edit(id, s => {
      const validated = validateEvent(s, input);
      record = this.replayEvent(s, validated, deviceId);
      if (record) return { unchanged: true };
      this.open(s, input.revision);
      record = this.appendEvent(s, validated, deviceId);
    }, 'input.event');
    return record;
  }

  events(id, after = 0, limit = 100) {
    const s = this.require(id);
    const records = s.events.filter(e => e.id > after).slice(0, limit);
    return { events: clone(records), nextCursor: records.at(-1)?.id ?? after,
      truncated: !!s.events.length && after < s.events[0].id - 1, latestCursor: s.eventCursor,
      replayWindow: EVENT_RECEIPT_LIMIT };
  }

  async note(id, input, deviceId) {
    object(input);
    if (Object.keys(input).some(key => !['text', 'values', 'revision', 'clientTime', 'eventId'].includes(key))) fail('Notes accept text and task-defined fields.');
    const noteText = text(input.text, 'Note', 8000, '').trim();
    const values = input.values === undefined ? undefined : jsonData(object(input.values, 'Note fields'), 64 * 1024);
    if (!noteText && !Object.keys(values ?? {}).length) fail('Enter a note.');
    const data = { text: noteText, ...(values === undefined ? {} : { values }) };
    const eventId = requestId(input.eventId, 'Event ID');
    let note;
    await this.edit(id, s => {
      if (s.status === 'cancelled') throw new HttpError(409, 'SESSION_CLOSED', 'This task was canceled.');
      const duplicate = eventId && s.notes.find(n => n.eventId === eventId && n.deviceId === deviceId);
      if (duplicate) {
        sameOperation(digest(duplicate.data ?? { text: duplicate.text }), digest(data));
        note = duplicate;
        return { unchanged: true };
      }
      if (eventId && this.replayEvent(s, { type: 'note', data, eventId }, deviceId)) {
        throw new HttpError(410, 'NOTE_DELETED', 'This note has been deleted.');
      }
      if ((values !== undefined || input.revision !== undefined) && input.revision !== s.revision) {
        throw new HttpError(409, 'REVISION_MISMATCH', 'The task was updated. Open the latest version before trying again.');
      }
      let fieldLabels;
      if (values !== undefined) {
        const fields = s.ui?.panel?.fields ?? [];
        if (!fields.length || Object.keys(values).length !== fields.length) fail('The note fields do not match the current panel.');
        validateValues({ fields }, values, true);
        fieldLabels = Object.fromEntries(fields.map(field => [field.id, field.label]));
      }
      if (s.notes.length >= 200) fail('Each task supports up to 200 notes.');
      const event = validateEvent(s, { type: 'note', data, clientTime: input.clientTime, eventId });
      note = { ...this.appendEvent(s, event, deviceId), text: noteText, ...(fieldLabels ? { fieldLabels } : {}) };
      s.notes.push(note);
      s.notesVersion = note.id;
    }, 'note.added');
    return note;
  }

  async deleteNote(id, noteId, deviceId) {
    const session = await this.edit(id, s => {
      const index = s.notes.findIndex(note => note.id === noteId);
      if (index < 0) return { unchanged: true };
      if (deviceId !== 'admin' && s.notes[index].deviceId !== deviceId) {
        throw new HttpError(403, 'NOTE_NOT_OWNED', 'You can only delete notes you added.');
      }
      s.notes.splice(index, 1);
      const event = validateEvent(s, { type: 'note.deleted', data: { noteId } });
      s.notesVersion = this.appendEvent(s, event, deviceId).id;
    }, 'note.deleted');
    return { noteId, notesVersion: session.notesVersion ?? 0 };
  }

  async submit(id, input, deviceId, savePreview) {
    object(input);
    const submissionId = requestId(input.submissionId, 'Submission ID');
    if (!submissionId) fail('A submission ID is required.');
    const preview = input.preview ? text(input.preview, 'Preview image', 12 * 1024 * 1024) : null;
    return this.edit(id, async s => {
      const data = validateFeedback(s, input.data);
      const payloadHash = digest({ revision: input.revision, data, preview });
      if (s.result?.submissionId === submissionId && s.result.deviceId === deviceId) {
        if (s.submissionPayloadHash) sameOperation(s.submissionPayloadHash, payloadHash);
        else sameOperation(digest(s.result.data), digest(data));
        return { unchanged: true };
      }
      this.open(s, input.revision);
      this.checkDraftVersion(s, input.baseDraftVersion);
      const previewUrl = preview ? await savePreview(preview) : undefined;
      s.result = { outputName: s.outputName || s.title, data, ...(previewUrl ? { previewUrl } : {}), submittedAt: iso(), submissionId, deviceId };
      s.submissionPayloadHash = payloadHash;
      s.status = 'completed';
      s.draft = null;
    }, 'session.completed');
  }

  result(id) {
    const s = this.require(id);
    return { status: s.status, sessionId: id, kind: s.kind, revision: s.revision, result: clone(s.result), notes: clone(s.notes) };
  }

  publicDevices() { return this.meta.devices.map(({ tokenHash: ignored, ...rest }) => ({ ...rest })); }
  get pairingRequired() { return this.meta.pairingRequired === true; }

  async setPairingRequired(required) {
    return this.serial('__meta', async () => {
      if (this.pairingRequired === required) return false;
      const next = { ...this.meta, pairingRequired: required };
      await atomicJSON(join(this.dataDir, 'state.json'), next);
      this.meta = next;
      return true;
    });
  }

  deviceForToken(token) {
    if (!token || token.length > 512) return null;
    return this.meta.devices.find(d => d.tokenHash === tokenHash(token)) ?? null;
  }
  async addDevice(input) {
    object(input);
    const name = text(input.name, 'Device name', 100, 'My iPad').trim() || 'My iPad';
    const capabilities = input.capabilities === undefined ? {} : object(input.capabilities);
    const safeCapabilities = {};
    for (const key of ['pointerEvents', 'touch', 'pressure', 'tilt', 'standalone', 'secureContext']) if (typeof capabilities[key] === 'boolean') safeCapabilities[key] = capabilities[key];
    for (const [key, min, max] of [['maxTouchPoints', 0, 64], ['width', 1, 16384], ['height', 1, 16384], ['devicePixelRatio', .1, 16]]) {
      const value = capabilities[key];
      if (Number.isFinite(value) && value >= min && value <= max && (key === 'devicePixelRatio' || Number.isInteger(value))) safeCapabilities[key] = value;
    }
    const token = randomBytes(32).toString('base64url');
    const device = { id: `d_${randomUUID()}`, name, createdAt: iso(), capabilities: safeCapabilities };
    await this.serial('__meta', async () => {
      if (this.meta.devices.length >= 32) fail('Up to 32 devices can be paired. Remove an unused device to continue.');
      const next = { ...this.meta, devices: [...this.meta.devices, { ...device, tokenHash: tokenHash(token) }] };
      await atomicJSON(join(this.dataDir, 'state.json'), next);
      this.meta = next;
    });
    this.changed('device.paired');
    return { device, token };
  }
  async removeDevice(id) {
    await this.serial('__meta', async () => {
      if (!this.meta.devices.some(d => d.id === id)) throw new HttpError(404, 'NOT_FOUND', 'No such device.');
      const next = { ...this.meta, devices: this.meta.devices.filter(d => d.id !== id) };
      await atomicJSON(join(this.dataDir, 'state.json'), next);
      this.meta = next;
    });
    this.changed('device.removed');
  }

  async export(id) {
    return this.serial(id, () => this.exportResult(id));
  }

  async exportResult(id) {
    const session = this.get(id);
    if (session.status !== 'completed') throw new HttpError(409, 'NOT_COMPLETED', 'Send the task before exporting its result.');
    const directory = join(this.dataDir, 'exports', id);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const jsonFile = join(directory, 'result.json');
    await atomicJSON(jsonFile, session);
    const files = [jsonFile];
    if (session.result.previewUrl) {
      const assetId = session.result.previewUrl.split('/').at(-1);
      const previewFile = join(directory, 'preview.png');
      await copyFile(join(this.dataDir, 'assets', `${assetId}.bin`), previewFile);
      files.push(previewFile);
    }
    if (session.result.data?.strokes) {
      const vectors = join(directory, 'strokes.json');
      await atomicJSON(vectors, session.result.data);
      files.push(vectors);
    }
    if (session.notes.length) {
      const notes = join(directory, 'notes.txt');
      await writeFile(notes, session.notes.map(n => `[${n.serverTime}] ${n.text}`).join('\n\n') + '\n', { mode: 0o600 });
      files.push(notes);
    }
    return { directory, files };
  }
}
