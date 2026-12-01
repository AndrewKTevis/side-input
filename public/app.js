import { DrawingSurface } from './canvas.js';
import { drawingColors } from './palette.js';
import { apiErrorText, resolveLanguage, translate } from './i18n.js';
import { EmbeddedViewport, observeShellViewport } from './viewport.js';

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const displayTitle = title => title.replace(/\s+[\u00b7\u2022\u2027\u2219\u22c5\u30fb]+\s+/gu, ' ');
const uid = () => { if (globalThis.crypto?.randomUUID) return crypto.randomUUID(); if (globalThis.crypto?.getRandomValues) return [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, '0')).join(''); return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`; };
const kinds = { annotate: 'Annotation', sketch: 'Sketch', choice: 'Choice', controls: 'Controls', custom: 'Interactive page' };
const icons = {
  width: '<path d="M4 7h16M4 12h12M4 17h8"/>',
  more: '<path d="M5 12h.1M12 12h.1M19 12h.1" stroke-width="3"/>',
  finger: '<path d="M9 13V5a2 2 0 0 1 4 0v5l4 1a3 3 0 0 1 2 3v2a5 5 0 0 1-5 5h-2a5 5 0 0 1-4-2l-3-4a2 2 0 0 1 3-2l1 1"/>',
  pen: '<path d="m15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15Z"/>',
  marker: '<path d="m12 4 8 8-7 7-8-8Zm-7 7-2 6 4 4 6-2M3 21h8"/>',
  rectangle: '<rect x="4" y="5" width="16" height="14" rx="2"/>',
  arrow: '<path d="M5 19 19 5M8 5h11v11"/>',
  eraser: '<path d="m4 13 9-9a2 2 0 0 1 3 0l5 5a2 2 0 0 1 0 3l-8 8H9l-5-4a2 2 0 0 1 0-3Zm4-4 9 8M13 20h8"/>',
  pan: '<path d="M8 12V6a2 2 0 0 1 4 0v6-8a2 2 0 0 1 4 0v8-5a2 2 0 0 1 4 0v8c0 4-2 7-6 7h-1c-3 0-4-2-6-4l-3-4a2 2 0 0 1 3-3Z"/>',
  undo: '<path d="M8 4 3 9l5 5M3 9h11a7 7 0 0 1 0 14"/>',
  redo: '<path d="m16 4 5 5-5 5M21 9H10a7 7 0 0 0 0 14"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
  moon: '<path d="M20.8 14.4A9 9 0 0 1 9.6 3.2a9 9 0 1 0 11.2 11.2Z"/>',
  language: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3.5 9h17m-17 6h17"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 5-5 4 4 4-6 5 6"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
  tablet: '<rect x="5" y="2" width="14" height="20" rx="3"/><path d="M10 18h4"/>',
  sliders: '<path d="M4 6h5m5 0h6M4 12h10m5 0h1M4 18h2m5 0h9"/><circle cx="11" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="8" cy="18" r="2"/>',
  code: '<path d="m8 6-6 6 6 6m8-12 6 6-6 6M14 3l-4 18"/>',
  note: '<path d="M20 12v5a3 3 0 0 1-3 3H7l-4 2V6a3 3 0 0 1 3-3h11a3 3 0 0 1 3 3v6Z"/><path d="M7 8h9M7 12h7"/>',
  expand: '<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/>',
  home: '<path d="m3 10 9-7 9 7v10H3ZM9 20v-8h6v8"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V3H3v13h5"/>',
  refresh: '<path d="M20 8a9 9 0 1 0 1 7M20 3v6h-6"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',
  chevron: '<path d="m8 5 7 7-7 7"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  computer: '<rect x="3" y="4" width="18" height="13" rx="1.5"/><path d="M12 17v4m-4 0h8"/>',
  play: '<path d="m9 5 11 7-11 7Z"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M10 3h4l.6 2.6 1.7 1 2.5-.8 2 3.4-1.9 1.9v2l1.9 1.9-2 3.4-2.5-.8-1.7 1L14 21h-4l-.6-2.5-1.7-1-2.5.8-2-3.4 1.9-1.9v-2L3.2 9.3l2-3.4 2.5.8 1.7-1Z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  link: '<path d="m10 13 4-4m-6 7-2 2a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0m-1 1 2-2a4 4 0 0 1 6 6l-5 5a4 4 0 0 1-6 0" transform="translate(2 0)"/>',
};
const icon = (name, cls = '') => `<svg class="icon ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || icons.code}</svg>`;
const kindIcon = kind => ({ annotate: 'image', sketch: 'pen', choice: 'grid', controls: 'sliders', custom: 'code' }[kind] || 'code');
const brandMark = '<img src="/icon.svg?v=2" alt="" width="25" height="25">';
const connectionBrand = `<footer class="connection-brand">${brandMark}<span>Side Input</span></footer>`;
const labels = { pen: 'Pen', marker: 'Highlighter', rectangle: 'Rectangle', arrow: 'Arrow', eraser: 'Eraser', pan: 'Pan' };

class ApiError extends Error { constructor(message, status, code) { super(message); this.status = status; this.code = code; } }
function getStorage(storage, key) { try { return storage.getItem(key); } catch { return null; } }
function setStorage(storage, key, value) { try { value === null ? storage.removeItem(key) : storage.setItem(key, value); return true; } catch { return false; } }
const languageKey = 'side-input.language';
const openedSessionsKey = 'side-input.opened-sessions';
const languageOptions = ['en', 'zh'];
let language = resolveLanguage(getStorage(localStorage, languageKey), navigator.language || navigator.languages?.[0]);
const t = (source, values) => translate(language, source, values);
const copy = source => `<span data-copy="${esc(source)}">${esc(t(source))}</span>`;
const copyAttr = (attribute, source) => `data-copy-${attribute}="${esc(source)}" ${attribute}="${esc(t(source))}"`;
function setCopy(node, source) { node.dataset.copy = source; node.textContent = t(source); }

function readOpenedSessions() {
  try {
    const saved = JSON.parse(getStorage(localStorage, openedSessionsKey) || '[]');
    return Array.isArray(saved) ? saved.filter(id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(id)) : [];
  } catch { return []; }
}

const openedSessions = new Set(readOpenedSessions());
function rememberOpenedSession(id) {
  if (openedSessions.has(id)) return;
  for (const saved of readOpenedSessions()) openedSessions.add(saved);
  openedSessions.add(id);
  setStorage(localStorage, openedSessionsKey, JSON.stringify([...openedSessions].slice(-1000)));
}

function languageButtons() {
  const names = { en: '<span lang="en">English</span>', zh: '<span lang="zh-CN">' + esc(translate('zh', 'Chinese')) + '</span>' };
  return languageOptions.map(option => `<button type="button" data-language="${option}" aria-pressed="${language === option}">${names[option]}</button>`).join('');
}

function languageControl() {
  return `<div class="language-control" id="language-control">
    <button class="icon-button language-toggle" id="language-toggle" type="button" ${copyAttr('aria-label', 'Language')} aria-controls="language-menu" aria-expanded="false">${icon('language')}</button>
    <div class="language-menu" id="language-menu" role="group" ${copyAttr('aria-label', 'Language')} hidden>${languageButtons()}</div>
  </div>`;
}

function languageSetting() {
  return `<div class="setting-item language-setting"><span id="language-label">${copy('Language')}</span>
    <div class="language-options" role="group" aria-labelledby="language-label">${languageButtons()}</div>
  </div>`;
}

function setLanguageMenu(open, restore = false) {
  const menu = $('#language-menu'), button = $('#language-toggle');
  if (!menu || !button) return;
  menu.hidden = !open;
  button.setAttribute('aria-expanded', String(open));
  if (open) $('[aria-pressed="true"]', menu)?.focus({ preventScroll: true });
  else if (restore) button.focus({ preventScroll: true });
}

function applyLanguage() {
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en';
  const boot = $('.boot');
  if (boot) boot.textContent = t('Connecting…');
  for (const node of $$('[data-copy]')) node.textContent = t(node.dataset.copy);
  for (const attr of ['aria-label', 'title', 'placeholder', 'alt']) {
    for (const node of $$(`[data-copy-${attr}]`)) node.setAttribute(attr, t(node.getAttribute(`data-copy-${attr}`)));
  }
  for (const button of $$('[data-language]')) button.setAttribute('aria-pressed', String(button.dataset.language === language));
  for (const button of $$('button[data-color]')) button.setAttribute('aria-label', t('Color {color}', { color: button.dataset.color }));
  renderList();
  applyTheme();
  updateSaveStatus();
  updateChoiceCount();
  if (state.current) renderNoteHistory();
  if (surface) surface.overlay.setAttribute('aria-label', t('Writing area'));
  updateZoomControls();
  layoutToolbar?.();
}

const themeKey = 'side-input.theme';
const systemTheme = window.matchMedia?.('(prefers-color-scheme: dark)');
let preferredTheme = getStorage(localStorage, themeKey);
if (preferredTheme !== 'light' && preferredTheme !== 'dark') preferredTheme = null;

function applyTheme() {
  const dark = (preferredTheme ?? (systemTheme?.matches ? 'dark' : 'light')) === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const toolbarButton = $('#theme-toggle');
  if (toolbarButton) {
    const name = t(dark ? 'Switch to light mode' : 'Switch to dark mode');
    toolbarButton.innerHTML = icon(dark ? 'sun' : 'moon');
    toolbarButton.setAttribute('aria-label', name);
    toolbarButton.title = name;
  }
  $('meta[name="theme-color"]')?.setAttribute('content', dark ? '#1a232d' : '#f8fafd');
}

function toggleTheme() {
  preferredTheme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  setStorage(localStorage, themeKey, preferredTheme);
  applyTheme();
}

systemTheme?.addEventListener?.('change', applyTheme);
// Persistent pairings and drafts retain their original storage keys.
const temporaryDeviceKey = 'side-input.device';
let token = getStorage(sessionStorage, 'touchbridge.admin') || getStorage(sessionStorage, temporaryDeviceKey) || getStorage(localStorage, 'touchbridge.device') || '';
const hash = new URLSearchParams(location.hash.slice(1));
if (hash.has('admin')) { token = hash.get('admin'); setStorage(sessionStorage, 'touchbridge.admin', token); }
let pairIntent = hash.has('pair') ? hash.get('pair').replace(/\D/g, '').slice(0, 6) : null;
const sessionFromHash = params => /^[A-Za-z0-9_-]{1,100}$/.test(params.get('session') || '') ? params.get('session') : null;
let entrySession = sessionFromHash(hash);
if (['admin', 'pair', 'connect', 'session'].some(key => hash.has(key))) history.replaceState(null, '', location.pathname + location.search);

function clearCredentials() {
  token = '';
  setStorage(sessionStorage, 'touchbridge.admin', null);
  setStorage(sessionStorage, temporaryDeviceKey, null);
  setStorage(localStorage, 'touchbridge.device', null);
}

const state = { role: null, sessions: [], activeSessionId: null, current: null, admin: null, view: 'idle', connected: false, loading: false };
let renderedTaskList = '';
let shellScale = 1;
let surface = null, customFrame = null, customChannel = '', customDraft = null, sdkText = null;
let customView = null, customReady = false, preparingSubmission = null;
let currentData = null, draftVersion = 0, savedVersion = 0, saveTimer, saving = null, saveQueued = false;
let sessionOpenSeq = 0, streamController, streamLoop = 0, lastEventId = '', refreshTimer;
let connectionText = 'Connecting', submissionId = null, customRequests = new Map();
let activationHint = null, offeredSessionId = null;
let controlTimers = new Set(), pendingSubmission = false, adminRefreshTimer, pairExpiryTimer;
let toolbarResizeObserver, layoutToolbar, localDraftTimer;
let noteRequest = null;
let noteText = '', noteFields = Object.create(null), noteSaveTimer, noteSaving = false;
const offerSoundKey = 'side-input.offer-sound', heardOffersKey = 'side-input.heard-offers';
let offerSoundEnabled = getStorage(localStorage, offerSoundKey) !== 'off';
let offerAudioContext, pendingOfferSound;
const heardOffers = new Set(readHeardOffers());
let localSavedVersion = 0, localSaveFailed = false, pendingDelivery = null, pendingSave = null, draftBlocked = false, localOnlyView = false, reconciling = null, lastFocus = null;
// IndexedDB is preferred for large drawings. Failed/blocked transactions fall
// back to localStorage, and callers receive the actual durable-write outcome.
const draftCache = {
  db: null,
  queues: new Map(),
  async open() {
    if (this.db) return this.db;
    this.db = new Promise(resolve => {
      if (!window.indexedDB) return resolve(null);
      let settled = false, req;
      const finish = value => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } else value?.close?.(); };
      const timer = setTimeout(() => finish(null), 2500);
      try {
        req = indexedDB.open('touchbridge', 1);
        req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('drafts')) req.result.createObjectStore('drafts'); };
        req.onsuccess = () => { req.result.onversionchange = () => { req.result.close(); this.db = null; }; finish(req.result); };
        req.onerror = req.onblocked = () => finish(null);
      } catch { finish(null); }
    });
    return this.db;
  },
  fallback(key) { try { return JSON.parse(getStorage(localStorage, `touchbridge.draft.${key}`) || 'null'); } catch { return null; } },
  async get(key) {
    if (this.queues.has(key)) await this.queues.get(key);
    const backup = this.fallback(key), db = await this.open();
    if (!db) return backup;
    const value = await new Promise(resolve => {
      let done = false;
      const finish = value => { if (!done) { done = true; clearTimeout(timer); resolve(value); } };
      const timer = setTimeout(() => finish(null), 2500);
      try { const req = db.transaction('drafts').objectStore('drafts').get(key); req.onsuccess = () => finish(req.result || null); req.onerror = () => finish(null); }
      catch { finish(null); }
    });
    return backup && (!value || (backup.updatedAt || 0) >= (value.updatedAt || 0)) ? backup : value;
  },
  async transaction(db, method, key, value) {
    return new Promise(resolve => {
      let done = false, tx;
      const finish = ok => { if (!done) { done = true; clearTimeout(timer); resolve(ok); } };
      const timer = setTimeout(() => { try { tx?.abort(); } catch {} finish(false); }, 3500);
      try {
        tx = db.transaction('drafts', 'readwrite');
        const store = tx.objectStore('drafts'); method === 'put' ? store.put(value, key) : store.delete(key);
        tx.oncomplete = () => finish(true); tx.onerror = tx.onabort = () => finish(false);
      } catch { finish(false); }
    });
  },
  serialize(key, work) {
    const previous = this.queues.get(key) || Promise.resolve();
    const next = previous.catch(() => {}).then(work).catch(() => false);
    this.queues.set(key, next);
    next.finally(() => { if (this.queues.get(key) === next) this.queues.delete(key); });
    return next;
  },
  put(key, value) {
    let snapshot; try { snapshot = structuredClone(value); } catch { return Promise.resolve(false); }
    return this.serialize(key, async () => {
      const db = await this.open();
      if (db && await this.transaction(db, 'put', key, snapshot)) { setStorage(localStorage, `touchbridge.draft.${key}`, null); return true; }
      return setStorage(localStorage, `touchbridge.draft.${key}`, JSON.stringify(snapshot));
    });
  },
  remove(key) {
    return this.serialize(key, async () => {
      const backupRemoved = setStorage(localStorage, `touchbridge.draft.${key}`, null), db = await this.open();
      return db ? (await this.transaction(db, 'delete', key)) && backupRemoved : backupRemoved;
    });
  },
};

async function api(path, { method = 'GET', body, rawBody, extraHeaders = {}, signal, timeout = 20000 } = {}) {
  const headers = { Accept: 'application/json', ...extraHeaders };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const controller = new AbortController(), cancel = () => controller.abort();
  if (signal?.aborted) controller.abort(); else signal?.addEventListener('abort', cancel, { once: true });
  let expired = false;
  const timer = setTimeout(() => { expired = true; controller.abort(); }, timeout);
  try {
    const res = await fetch(path, { method, headers, credentials: 'same-origin', body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body), signal: controller.signal });
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(apiErrorText(language, json?.error, res.status), res.status, json?.error?.code);
    return json;
  } catch (error) { if (expired) { const timeoutError = new Error('Connection timed out. Check that the computer is online.'); timeoutError.code = 'NETWORK_TIMEOUT'; throw timeoutError; } throw error; }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', cancel); }
}
const toastNotice = $('#toast'), toastMessage = $('#toast-message');
let toastTimer;
function hideToast() {
  clearTimeout(toastTimer);
  toastNotice.hidden = true;
  toastNotice.classList.remove('fading');
}
function toast(message) {
  hideToast();
  const host = $('.task-area') ?? $('#viewport-shell');
  if (host && toastNotice.parentElement !== host) host.append(toastNotice);
  setCopy(toastMessage, message);
  toastNotice.hidden = false;
  toastTimer = setTimeout(() => {
    toastNotice.classList.add('fading');
    toastTimer = setTimeout(hideToast, 200);
  }, 2000);
}
function setConnection(text, connected) { connectionText = text; state.connected = connected; updateSaveStatus(); }
function whenError(err) { if (err.name !== 'AbortError' && !err.noticeShown) toast(err.message || 'Connection interrupted. Try again.'); }
function relativeDate(value) { const date = new Date(value); if (!Number.isFinite(date.getTime())) return ''; return new Intl.DateTimeFormat(document.documentElement.lang, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date); }
function sessionSummary(session) { return { ...session, draft: undefined, result: undefined, resultAvailable: !!session.result }; }
function upsertSession(session) { const i = state.sessions.findIndex(s => s.id === session.id); if (i >= 0) state.sessions[i] = sessionSummary(session); else state.sessions.unshift(sessionSummary(session)); renderList(); }

function pairScreen(content) {
  state.role = null; state.current = null; state.view = 'pair';
  $('#app').innerHTML = `<main class="pair-screen"><header class="pair-brand">${brandMark}<span>Side Input</span>${languageControl()}</header>
    <section class="pair-content">${content}</section></main>`;
}

let pairingRequest = null;

function renderDisconnected(message = '') {
  pairScreen(`<h1>${copy('Connect to this computer')}</h1><p class="connection-address">${esc(location.host)}</p>
    <p class="form-error" role="alert">${esc(t(message))}</p><button type="button" class="button primary" id="connect-local">${copy('Connect')}</button>`);
  $('#connect-local').onclick = connectHere;
}

function connectHere() {
  if (pairingRequest) return pairingRequest;
  pairScreen(`<h1>${copy('Connecting to this computer…')}</h1>`);
  pairingRequest = connectDevice().then(() => {
    pairingRequest = null;
    return initialize();
  }, err => {
    pairingRequest = null;
    if (err.code === 'PAIR_CODE_REQUIRED') renderPairCode();
    else renderDisconnected(err.message);
  });
  return pairingRequest;
}

async function connectDevice(code) {
  const capabilities = {
    touch: navigator.maxTouchPoints > 0, maxTouchPoints: navigator.maxTouchPoints || 0,
    pointerEvents: 'PointerEvent' in window, width: screen.width, height: screen.height,
    devicePixelRatio: window.devicePixelRatio || 1, secureContext: window.isSecureContext,
  };
  const result = await api('/api/pair', { method: 'POST', body: { code, capabilities } });
  token = result.token; setStorage(sessionStorage, 'touchbridge.admin', null);
  setStorage(sessionStorage, temporaryDeviceKey, result.temporary ? token : null);
  if (!result.temporary && !setStorage(localStorage, 'touchbridge.device', token)) toast('This browser could not remember the connection.');
}

function codeForm(id, code = '', message = '') {
  return `<form id="${id}-form" class="pair-form" novalidate><label for="${id}-code">${copy('Six-digit pairing code')}</label>
    <input id="${id}-code" name="code" inputmode="numeric" pattern="[0-9]{6}" autocomplete="one-time-code" maxlength="6" value="${esc(code)}" required aria-describedby="${id}-error">
    <button class="button primary" type="submit">${copy('Connect')}</button><p id="${id}-error" class="form-error" role="alert">${esc(t(message))}</p></form>`;
}

function bindCodeForm(id, onConnected) {
  const input = $(`#${id}-code`), feedback = $(`#${id}-error`);
  input.addEventListener('input', () => { input.value = input.value.replace(/\D/g, ''); });
  $(`#${id}-form`).addEventListener('submit', async event => {
    event.preventDefault(); const button = $('button', event.currentTarget);
    if (!/^\d{6}$/.test(input.value)) { feedback.textContent = t('Enter the six-digit pairing code.'); input.focus(); return; }
    button.disabled = true; feedback.textContent = '';
    try { await connectDevice(input.value); await onConnected(); }
    catch (err) { feedback.textContent = err.message; button.disabled = false; }
  });
}

function renderPairCode(code, message) {
  pairScreen(`<h1>${copy('Connect to this computer')}</h1><p class="connection-address">${esc(location.host)}</p>${codeForm('pair', code, message)}`);
  bindCodeForm('pair', initialize);
}


function renderShell() {
  toolbarResizeObserver?.disconnect();
  layoutToolbar = null;
  renderedTaskList = '';
  $('#app').innerHTML = `<div class="app-shell">
    <header class="app-header">
      <div class="header-left">
        <button class="quiet-button session-menu" id="menu-button" type="button" ${copyAttr('aria-label', 'Sessions')} aria-controls="sidebar" aria-expanded="false">${icon('menu')}${copy('Sessions')}</button>
        <div class="task-heading" id="task-heading" hidden></div>
      </div>
      <div class="writing-tools" id="writing-tools" hidden></div>
      <div class="header-right">
        <button class="icon-button theme-toggle" id="theme-toggle" type="button"></button>
        ${languageControl()}
        <span class="sync-dot" id="save-status" data-state="pending"><span id="sync-label" class="sr-only" role="status" aria-live="polite">${esc(t('Connecting'))}</span></span>
        <div class="session-actions" id="task-actions" hidden></div>
      </div>
    </header>
    <div class="app-body">
      <aside class="sidebar" id="sidebar" ${copyAttr('aria-label', 'Sessions')}>
        <div class="sidebar-heading">
          <h2>${brandMark}${copy('Sessions')}</h2>
          <button class="icon-button" id="close-list" type="button" ${copyAttr('aria-label', 'Close sessions')}>${icon('close')}</button>
        </div>
        <nav id="session-list" ${copyAttr('aria-label', 'Pending sessions')}></nav>
        ${state.role === 'admin' ? `<div class="sidebar-commands">
          <button class="quiet-button" id="create-session">${icon('plus')}${copy('New task')}</button>
          <button class="quiet-button" id="create-demo">${icon('play')}${copy('Open example')}</button>
        </div>` : ''}
        <div class="sidebar-footer">
          <button class="quiet-button" id="settings">${icon('info')}${copy('Connection info')}</button>
        </div>
      </aside>
      <div class="sidebar-scrim" id="sidebar-scrim"></div>
      <div class="workspace">
        <section class="session-offer" id="session-offer" aria-labelledby="offer-label" hidden>
          <div class="offer-copy" role="status">
            <span id="offer-label">${copy('New session')}</span><strong id="offer-title"></strong>
          </div>
          <button class="quiet-button offer-open" id="open-offer" type="button">${copy('Open')}</button>
          <button class="icon-button offer-close" id="close-offer" type="button" ${copyAttr('aria-label', 'Dismiss new session')}>${icon('close')}</button>
        </section>
        <div class="agent-toolbar" id="agent-toolbar" hidden></div>
        <div class="task-area">
          <main class="main-area" id="main"></main>
          <aside class="note-panel" id="note-panel" aria-labelledby="note-title" hidden></aside>
        </div>
      </div>
    </div>
  </div>`;
  const shell = $('.app-shell');
  $('.task-area', shell).append(toastNotice);
  $('.app-header', shell).addEventListener('click', suppressPalmClick, true);
  $('#agent-toolbar').addEventListener('click', suppressPalmClick, true);
  $('#menu-button').onclick = () => setSidebar(!$('#sidebar').classList.contains('open'));
  $('#theme-toggle').onclick = toggleTheme;
  $('#open-offer').onclick = () => {
    if (offeredSessionId && !surface?.penDown && !surface?.dirty) openSession(offeredSessionId);
  };
  $('#close-offer').onclick = () => { offeredSessionId = null; renderSessionOffer(); };
  applyTheme();
  $('#sidebar-scrim').onclick = $('#close-list').onclick = () => closeSidebar();
  $('#create-session')?.addEventListener('click', () => { closeSidebar(); showCreate(); });
  $('#create-demo')?.addEventListener('click', () => { closeSidebar(); createDemo(); });
  $('#settings').onclick = () => { closeSidebar(); return state.role === 'admin' ? showConnections() : showDeviceSettings(); };
  renderList(); closeSidebar(false);
}

function guardViewportGestures() {
  const options = { capture: true, passive: false };
  const cancel = event => { if (event.cancelable) event.preventDefault(); };
  const element = event => event.target?.closest ? event.target : event.target?.parentElement;
  const chrome = '.app-header, .sidebar-heading, .sidebar-commands, .sidebar-footer, .agent-toolbar, .workspace-footer, .note-panel-header, .session-offer, .dialog-heading';
  const action = 'button, a[href], input, select, textarea, label, summary, [contenteditable], [role="button"]';
  const isPinch = touches => touches.length > 1 && Array.from(touches).filter(touch => touch.touchType !== 'stylus').length > 1;
  let noteDrag;
  // Keep native zoom out of the viewport even if the fingers land in different controls.
  for (const name of ['gesturestart', 'gesturechange', 'gestureend']) window.addEventListener(name, cancel, options);
  window.addEventListener('touchstart', event => {
    noteDrag = null;
    if (isPinch(event.touches)) { cancel(event); return; }
    const target = element(event), touch = event.touches[0];
    if (!touch || !target?.closest('#note-panel') || target.closest('input[type="range"]')) return;
    noteDrag = { id: touch.identifier, x: touch.clientX, y: touch.clientY, at: event.timeStamp,
      editable: !!target.closest('input, textarea, [contenteditable]'), horizontal: null };
  }, options);
  window.addEventListener('touchmove', event => {
    if (isPinch(event.touches)) { noteDrag = null; cancel(event); return; }
    const touch = event.touches[0];
    if (!noteDrag || touch?.identifier !== noteDrag.id) return;
    if (noteDrag.horizontal === null) {
      const x = Math.abs(touch.clientX - noteDrag.x), y = Math.abs(touch.clientY - noteDrag.y);
      if (Math.max(x, y) < 6) return;
      // Allow the native text-selection drag that follows a long press.
      noteDrag.horizontal = x > y && (!noteDrag.editable || event.timeStamp - noteDrag.at < 350);
    }
    if (noteDrag.horizontal) cancel(event);
  }, options);
  window.addEventListener('touchend', event => {
    noteDrag = null;
    const target = element(event);
    // Older Safari can smart-zoom noninteractive labels on a second tap.
    if (!event.touches.length && target?.closest(chrome) && !target.closest(action)) cancel(event);
  }, options);
  window.addEventListener('touchcancel', () => { noteDrag = null; }, options);
  window.addEventListener('wheel', event => {
    if (event.ctrlKey || event.metaKey || (element(event)?.closest('#note-panel') && Math.abs(event.deltaX) > Math.abs(event.deltaY))) cancel(event);
  }, options);
  const cancelChromeSelection = event => {
    if (element(event)?.closest(chrome)) cancel(event);
  };
  window.addEventListener('selectstart', cancelChromeSelection, options);
  window.addEventListener('contextmenu', cancelChromeSelection, options);
}
guardViewportGestures();

function suppressPalmClick(event) {
  if (!event.detail || !surface?.penDown) return;
  event.preventDefault();
  event.stopImmediatePropagation();
}

function sessionRow(session) {
  const current = state.current?.id === session.id;
  return `<button class="session-link${current ? ' selected' : ''}" data-session="${esc(session.id)}"${current ? ' aria-current="true"' : ''}>
    <span class="session-type-icon">${icon(kindIcon(session.kind))}</span>
    <span class="session-link-text"><strong>${esc(displayTitle(session.title))}</strong><small>${esc(t(kinds[session.kind]))}</small></span>
    ${openedSessions.has(session.id) ? '' : `<span class="unopened-dot" aria-hidden="true"></span><span class="sr-only">${esc(t('Unopened'))}</span>`}
  </button>`;
}

const pendingTasks = () => state.sessions.filter(session => session.status === 'open');

function renderList() {
  const nav = $('#session-list'); if (!nav) return;
  const visible = pendingTasks();
  const hint = $('#idle-hint');
  if (hint) hint.textContent = t(visible.length ? 'Select a session.' : 'No pending sessions');
  const markup = visible.length ? visible.map(sessionRow).join('<hr class="session-divider" aria-hidden="true">')
    : `<p class="nav-empty">${esc(t('No pending sessions'))}</p>`;
  if (markup === renderedTaskList) return;
  const focusId = document.activeElement?.dataset?.session;
  nav.innerHTML = renderedTaskList = markup;
  const buttons = $$('[data-session]', nav);
  buttons.forEach(button => button.onclick = () => openSession(button.dataset.session));
  if (focusId) buttons.find(button => button.dataset.session === focusId)?.focus({ preventScroll: true });
}

function renderSessionOffer() {
  const panel = $('#session-offer');
  if (!panel) return;
  const session = state.sessions.find(item => item.id === offeredSessionId && item.status === 'open');
  if (!session || session.id === state.current?.id) {
    offeredSessionId = null;
    pendingOfferSound = null;
    if (!panel.hidden) {
      panel.hidden = true;
      syncOverlayViewport();
    }
    return;
  }
  if (surface?.penDown || surface?.dirty) return;
  const title = $('#offer-title'), name = displayTitle(session.title);
  if (title.textContent !== name) title.textContent = name;
  $('#open-offer').disabled = state.loading || pendingSubmission || !!preparingSubmission || !!pendingDelivery;
  if (panel.hidden) {
    panel.hidden = false;
    syncOverlayViewport();
  }
  const key = `${session.id}:${session.revision || 1}`;
  if (state.role === 'device' && offerSoundEnabled && !heardOffers.has(key)) {
    pendingOfferSound = key;
    playOfferSound();
  }
}

function readHeardOffers() {
  try {
    const values = JSON.parse(getStorage(localStorage, heardOffersKey) || '[]');
    return Array.isArray(values) ? values.filter(key => typeof key === 'string').slice(-200) : [];
  } catch { return []; }
}

function playOfferSound() {
  const key = pendingOfferSound, context = offerAudioContext;
  if (!key || !offerSoundEnabled || heardOffers.has(key) || document.visibilityState !== 'visible' || context?.state !== 'running') return;
  try {
    const now = context.currentTime;
    for (const [index, frequency] of [740, 880].entries()) {
      const start = now + index * .29, sound = context.createOscillator(), volume = context.createGain();
      sound.type = 'sine'; sound.frequency.value = frequency;
      volume.gain.setValueAtTime(.001, start);
      volume.gain.exponentialRampToValueAtTime(.42, start + .018);
      volume.gain.exponentialRampToValueAtTime(.001, start + .20);
      sound.connect(volume); volume.connect(context.destination);
      sound.onended = () => { sound.disconnect(); volume.disconnect(); };
      sound.start(start); sound.stop(start + .21);
    }
    pendingOfferSound = null;
    heardOffers.add(key);
    if (heardOffers.size > 200) heardOffers.delete(heardOffers.values().next().value);
    setStorage(localStorage, heardOffersKey, JSON.stringify([...heardOffers]));
  } catch { /* The browser can suspend the output device between updates. */ }
}

function armOfferSound(event) {
  if (!event.isTrusted || !offerSoundEnabled || state.role !== 'device') return;
  const Audio = window.AudioContext ?? window.webkitAudioContext;
  if (!Audio) return;
  try {
    offerAudioContext ||= new Audio();
    if (offerAudioContext.state === 'running') playOfferSound();
    else offerAudioContext.resume().then(playOfferSound, () => {});
  } catch { /* Retry on the next interaction if the browser is still blocking audio. */ }
}
window.addEventListener('pointerup', armOfferSound, true);
window.addEventListener('click', armOfferSound, true);
window.addEventListener('keydown', armOfferSound, true);

async function preserveBeforeLeaving() {
  if (!state.current) return true;
  surface?.finishStroke();
  if (pendingSubmission || preparingSubmission || noteSaving) return false;
  if ((noteText || Object.keys(noteFields).length || noteRequest) && !await persistNoteDraft()) { toast('The note draft is not saved yet. Keep this page open.'); return false; }
  if (pendingDelivery) {
    if (pendingDelivery.volatile) { showPendingDelivery(); return false; }
    if (await persistWorking()) return true;
    const saved = await draftCache.get(`${state.current.id}:${state.current.revision}`);
    if (saved?.submission?.body.submissionId === pendingDelivery.body.submissionId) return true;
    showStorageFailure(false); return false;
  }
  await saveDraftNow();
  if (savedVersion >= draftVersion && !pendingSave) return true;
  if (await persistWorking()) return true;
  showStorageFailure(false); return false;
}
function renderIdle() {
  $('#main').innerHTML = '<div class="idle-workspace"><p id="idle-hint"></p></div>';
  renderList();
}

function setSidebar(open, moveFocus = true) {
  const sidebar = $('#sidebar'); if (!sidebar) return;
  const restoreFocus = moveFocus && !open && sidebar.classList.contains('open');
  sidebar.classList.toggle('open', open);
  sidebar.inert = !open;
  $('#menu-button')?.setAttribute('aria-expanded', String(open));
  $('.workspace').inert = open;
  $('#task-actions').inert = open;
  $('#task-heading').inert = open;
  if (open) {
    closeToolPopovers();
    setNotePanel(false, false);
    renderList();
    if (moveFocus) $('#close-list')?.focus({ preventScroll: true });
  } else if (restoreFocus) $('#menu-button')?.focus({ preventScroll: true });
  setSubmissionLock();
}
function closeSidebar(restore = true) { setSidebar(false, restore); }

function dialog(html, onOpen) {
  closeToolPopovers();
  setLanguageMenu(false);
  const el = $('#dialog'), alreadyOpen = el.open;
  if (!alreadyOpen) lastFocus = document.activeElement;
  el.innerHTML = `<button class="dialog-close icon-button" ${copyAttr('aria-label', 'Close')}>${icon('close')}</button>${html}`;
  $('.dialog-close', el).onclick = () => el.close();
  const title = $('.dialog-heading h2', el);
  if (title) {
    title.id = 'dialog-title';
    el.setAttribute('aria-labelledby', title.id);
  }
  if (!alreadyOpen) el.showModal();
  syncOverlayViewport();
  onOpen?.(el);
}
function syncOverlayViewport() {
  const viewport = window.visualViewport;
  if (!viewport || viewport.height <= 0) return;
  const modal = $('#dialog'), notes = $('#note-panel');
  const el = modal.open ? modal : notes;
  if (!el || el.hidden) return;
  if (el === modal) {
    el.style.setProperty('--dialog-center', `${viewport.offsetTop + viewport.height / 2}px`);
    el.style.setProperty('--dialog-height', `${viewport.height / shellScale}px`);
  } else {
    const available = viewport.offsetTop + viewport.height - el.getBoundingClientRect().top;
    el.style.setProperty('--note-visible-height', `${Math.max(0, available / shellScale)}px`);
  }
  const focus = document.activeElement;
  if (!focus?.matches('input:not([type="hidden"]), textarea') || !el.contains(focus)) return;
  const field = focus.getBoundingClientRect(), bounds = el.getBoundingClientRect();
  const inset = 12 * shellScale;
  if (field.bottom > bounds.bottom - inset) el.scrollTop += (field.bottom - bounds.bottom + inset) / shellScale;
  else if (field.top < bounds.top + inset) el.scrollTop -= (bounds.top - field.top + inset) / shellScale;
}
$('#dialog').addEventListener('close', () => { lastFocus?.focus?.({ preventScroll: true }); });
$('#dialog').addEventListener('click', e => { if (e.target === e.currentTarget) { const r = e.currentTarget.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) e.currentTarget.close(); } });

function selectControl(id, labelId, options, value, { disabled = false, field } = {}) {
  const active = options.find(option => option.value === value) || options[0];
  return `<div class="app-select">
    <input type="hidden" id="${esc(id)}" value="${esc(active?.value)}"${field ? ` data-field="${esc(field)}" data-field-type="select"` : ''}>
    <button class="select-trigger" type="button" aria-labelledby="${esc(labelId)} ${esc(id)}-caption" aria-controls="${esc(id)}-options" aria-expanded="false"${disabled ? ' disabled' : ''}>
      <span id="${esc(id)}-caption">${esc(active?.label)}</span>${icon('chevron')}
    </button>
    <div class="select-options" id="${esc(id)}-options" hidden>
      ${options.map(option => `<button type="button" data-value="${esc(option.value)}" aria-pressed="${option === active}">${esc(option.label)}</button>`).join('')}
    </div>
  </div>`;
}

function bindSelects(root) {
  for (const picker of $$('.app-select', root)) {
    const trigger = $('.select-trigger', picker), input = $('input', picker), options = $('.select-options', picker);
    const choices = $$('button', options);
    const setOpen = open => { options.hidden = !open; trigger.setAttribute('aria-expanded', String(open)); };
    trigger.onclick = () => setOpen(options.hidden);
    for (const choice of choices) choice.onclick = () => {
      const value = choice.dataset.value;
      setOpen(false); trigger.focus({ preventScroll: true });
      if (input.value === value) return;
      input.value = value; $('span', trigger).textContent = choice.textContent;
      for (const other of choices) other.setAttribute('aria-pressed', String(other === choice));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    picker.addEventListener('focusout', event => {
      if (event.relatedTarget && !picker.contains(event.relatedTarget)) setOpen(false);
    });
    picker.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !options.hidden) {
        event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.focus();
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const index = choices.indexOf(event.target), direction = event.key === 'ArrowDown' ? 1 : -1;
        setOpen(true);
        choices[index < 0 ? choices.findIndex(choice => choice.dataset.value === input.value) : (index + direction + choices.length) % choices.length]?.focus();
      }
    });
  }
}


async function showConnections() {
  try {
    state.admin = await api('/api/admin/status');
    schedulePairExpiry(state.admin);
    renderConnections(state.admin);
  } catch (err) { whenError(err); }
}

function renderConnections(info) {
  const remembered = $('#dialog').open ? $('#lan-url')?.value : null;
  const urls = info.urls?.length ? info.urls : [location.origin];
  const required = info.pairing.required !== false;
  dialog(`<div class="dialog-heading"><h2>${copy('Connection info')}</h2></div>
    <div class="connect-layout">
      <div class="qr-box"><img id="pair-qr" ${copyAttr('alt', 'QR code to connect from an iPad')} width="180" height="180"></div>
      <div class="connect-details">
        <label id="lan-url-label">${copy('Local network address')}</label>
        ${selectControl('lan-url', 'lan-url-label', urls.map(url => ({ value: url, label: url })), remembered)}
        <button class="text-button" id="copy-link">${icon('copy')}${copy('Copy link')}</button>
        <label class="pair-toggle"><input id="require-code" type="checkbox"${required ? ' checked' : ''}>${copy('Require a code for new devices')}</label>
        ${required ? `<div class="pair-code-controls">
          <output class="pair-code-large" ${copyAttr('aria-label', 'Pairing code')}>${esc(info.pairing.code)}</output>
          <button class="icon-button" id="rotate-code" ${copyAttr('title', 'Change pairing code')} ${copyAttr('aria-label', 'Change pairing code')}>${icon('refresh')}</button>
        </div>` : ''}
      </div>
    </div>
    <div class="paired-devices"><h3>${copy('Paired devices')}</h3>${info.devices?.length ? info.devices.map(device => `
      <div class="device-row"><span>${icon('tablet')}<span><strong>${esc(device.name)}</strong><small>${device.lastSeen ? `${copy('Last seen')} ${esc(relativeDate(device.lastSeen))}` : copy('Paired')}</small></span></span>
      <button class="text-button danger" data-revoke="${esc(device.id)}">${copy('Remove')}</button></div>`).join('') : `<p class="muted-text">${copy('No paired devices')}</p>`}
    </div>${languageSetting()}${connectionBrand}`, el => {
    bindSelects(el);
    const pairingUrl = () => new URL('/', $('#lan-url').value).href;
    const updateQR = () => { $('#pair-qr').src = `/api/admin/qr.svg?url=${encodeURIComponent(pairingUrl())}`; };
    $('#lan-url').onchange = updateQR;
    updateQR();
    $('#copy-link').onclick = () => copyText(pairingUrl());
    $('#require-code').onchange = async event => {
      const control = event.currentTarget;
      control.disabled = true;
      try { await api('/api/admin/pairing', { method: 'PATCH', body: { required: control.checked } }); await refreshAdminStatus(); }
      catch (err) { control.checked = required; whenError(err); }
      finally { control.disabled = false; }
    };
    const rotate = $('#rotate-code');
    if (rotate) rotate.onclick = async () => {
      try { await api('/api/admin/pairing', { method: 'POST', body: {} }); await refreshAdminStatus(); }
      catch (err) { whenError(err); }
    };
    $$('[data-revoke]', el).forEach(button => button.onclick = async () => {
      try { await api(`/api/admin/devices/${encodeURIComponent(button.dataset.revoke)}`, { method: 'DELETE' }); await refreshAdminStatus(); }
      catch (err) { whenError(err); }
    });
  });
}
function showDeviceSettings() {
  dialog(`<div class="dialog-heading"><h2>${copy('Connection info')}</h2><p>${esc(location.host)}</p></div>
    <div class="setting-item">${copy('Connection status')}<strong id="connection-info-status">${esc(t(connectionText))}</strong></div>
    <div class="setting-item">${copy('Touch input')}<strong>${copy(navigator.maxTouchPoints ? 'Available' : 'Unavailable')}</strong></div>
    <label class="setting-item offer-sound-setting">${copy('New task sound')}<input type="checkbox" id="offer-sound"${offerSoundEnabled ? ' checked' : ''}></label>
    ${languageSetting()}<button class="button secondary wide" id="forget-device">${copy('Disconnect')}</button>${connectionBrand}`, () => {
    $('#offer-sound').onchange = event => {
      offerSoundEnabled = event.target.checked;
      setStorage(localStorage, offerSoundKey, offerSoundEnabled ? 'on' : 'off');
      if (offerSoundEnabled) armOfferSound(event);
    };
    $('#forget-device').onclick = async () => {
      if (pendingSubmission || state.loading) return;
      $('#forget-device').disabled = true; state.loading = true; setSubmissionLock();
      try {
        if (!await preserveBeforeLeaving()) { $('#dialog').close(); return; }
        ++streamLoop; streamController?.abort();
        try { await api('/api/logout', { method: 'POST', body: {}, timeout: 3500 }); }
        catch { toast('This device is disconnected. Remove its pairing on the computer when it is back online.'); }
        destroyView(); clearCredentials(); $('#dialog').close(); renderDisconnected();
      } finally { state.loading = false; $('#forget-device') && ($('#forget-device').disabled = false); setSubmissionLock(); }
    };
  });
}
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
    else { const el = document.createElement('textarea'); el.value = text; el.style.position = 'fixed'; el.style.opacity = '0'; document.body.append(el); el.select(); const ok = document.execCommand('copy'); el.remove(); if (!ok) throw new Error(); }
    toast('Link copied');
  } catch { toast('Touch and hold the address to copy it.'); }
}
async function createDemo() {
  const buttons = [$('#create-demo')].filter(Boolean); buttons.forEach(b => b.disabled = true);
  try { const result = await api('/api/demo', { method: 'POST', body: { sample: 'pelican-ride' } }); await refreshState(); if (result.sessions?.[0]) await openSession(result.sessions[0].id); }
  catch (err) { whenError(err); } finally { buttons.forEach(b => b.disabled = false); }
}
function showCreate() {
  dialog(`<div class="dialog-heading"><h2>${copy('New task')}</h2></div><form id="create-form" class="stack-form" novalidate>
    <div><div id="create-kind-label" class="field-label">${copy('Type')}</div>${selectControl('create-kind', 'create-kind-label', [{ value: 'sketch', label: t('Sketch or annotation') }, { value: 'custom', label: t('Interactive page') }], 'sketch')}</div>
    <label>${copy('Task name')}<input name="title" maxlength="160" value="${esc(t('Sketch'))}" required></label>
    <label>${copy('Output name')}<input name="outputName" maxlength="160" ${copyAttr('placeholder', 'Use the task name by default')}></label>
    <label>${copy('Instructions')}<textarea name="instructions" rows="2" maxlength="2000"></textarea></label>
    <label id="create-image-field">${copy('Background image (optional)')}<input type="file" id="image-file" accept="image/png,image/jpeg,image/webp"></label>
    <label id="create-html-field" hidden>${copy('Self-contained HTML')}<input type="file" id="html-file" accept=".html,.htm,text/html" disabled></label>
    <p id="create-error" class="form-error" role="alert"></p>
    <button class="button primary" type="submit">${copy('Create and open')}</button>
  </form>`, el => {
    bindSelects(el);
    function updateFileField() {
      const custom = $('#create-kind').value === 'custom';
      $('#create-image-field').hidden = custom;
      $('#create-html-field').hidden = $('#html-file').disabled = !custom;
      $('#html-file').required = custom;
      const title = $('#create-form').elements.title;
      if (title.value === t('Sketch') || title.value === t('Interactive page')) title.value = t(custom ? 'Interactive page' : 'Sketch');
    }
    $('#create-kind').onchange = updateFileField;
    updateFileField();
    $('#create-form').onsubmit = async e => {
      e.preventDefault(); const form = e.currentTarget, button = $('button[type=submit]', form); button.disabled = true;
      try {
        const title = form.elements.title.value.trim();
        if (!title) throw new Error('Enter a task name.');
        let kind = $('#create-kind').value, config = { width: 1200, height: 800, pressure: true, tools: ['pen', 'marker', 'rectangle', 'arrow', 'eraser', 'pan'] };
        const file = $('#image-file').files[0];
        if (kind === 'custom') {
          const html = $('#html-file').files[0];
          if (!html || html.size === 0 || !/\.html?$/i.test(html.name)) throw new Error('Choose an HTML file.');
          if (html.size > 1024 * 1024) throw new Error('Choose an HTML file smaller than 1 MiB.');
          config = { html: await html.text() };
        } else if (file) {
          if (file.size > 12 * 1024 * 1024) throw new Error('Choose an image smaller than 12 MB.');
          button.textContent = t('Uploading…');
          const mime = file.type || ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' }[file.name.split('.').at(-1).toLowerCase()]);
          if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime)) throw new Error('Choose a PNG, JPEG, or WebP image.');
          const objectUrl = URL.createObjectURL(file);
          let dimensions;
          try { dimensions = await new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight }); img.onerror = () => reject(new Error('Could not open the image.')); img.src = objectUrl; }); }
          finally { URL.revokeObjectURL(objectUrl); }
          const asset = await api('/api/assets', { method: 'POST', rawBody: file, extraHeaders: { 'Content-Type': mime, 'X-Asset-Name': encodeURIComponent(file.name) }, timeout: 30000 });
          config = { ...config, ...dimensions, image: asset.url }; kind = 'annotate';
        }
        const instructions = form.elements.instructions.value.trim();
        const session = await api('/api/sessions', { method: 'POST', body: { kind, title, outputName: form.elements.outputName.value.trim(), instructions, config,
          ...(instructions ? { ui: { panel: { text: instructions } } } : {}) } });
        await api(`/api/sessions/${session.id}/activate`, { method: 'POST', body: {} }); $('#dialog').close(); upsertSession(session); await openSession(session.id);
      } catch (err) { $('#create-error').textContent = t(err.message || 'Could not create the task. Try again.'); button.disabled = false; button.textContent = t('Create and open'); }
    };
  });
}

function destroyView() {
  preparingSubmission?.finish(new DOMException('Session changed.', 'AbortError'));
  customReady = false;
  clearTimeout(localDraftTimer); localDraftTimer = null;
  clearTimeout(noteSaveTimer);
  noteRequest = null;
  noteText = ''; noteFields = Object.create(null);
  layoutToolbar = null;
  toolbarResizeObserver?.disconnect();
  customView?.destroy();
  customView = null;
  clearTimeout(saveTimer); for (const timer of controlTimers) clearTimeout(timer); controlTimers.clear(); surface?.destroy(); surface = null; customFrame = null; customChannel = ''; customDraft = null; customRequests.clear();
  currentData = null; draftVersion = savedVersion = localSavedVersion = 0; localSaveFailed = false; submissionId = null; pendingDelivery = pendingSave = null; draftBlocked = false; localOnlyView = false;
}
async function openSession(id, options = {}) {
  const moveFocus = options.focus !== false;
  if (state.loading || (state.current?.id === id && !options.force)) { closeSidebar(moveFocus); return; }
  const seq = ++sessionOpenSeq; state.loading = true; setSubmissionLock();
  try {
    surface?.finishStroke();
    if (options.remote && state.current?.id === id && currentData !== null) {
      if (!await draftCache.put(`${id}:${state.current.revision}:conflict:${Date.now()}`, workingRecord())) {
        throw new Error('Could not save a local copy. Download your work before switching.');
      }
    } else if (!await preserveBeforeLeaving()) return;
    const session = await api(`/api/sessions/${encodeURIComponent(id)}`);
    const observed = structuredClone(session);
    const cached = options.remote ? null : await draftCache.get(`${id}:${session.revision}`);
    const savedNote = session.status === 'open' ? await draftCache.get(noteDraftKey(session)) : null;
    if (seq !== sessionOpenSeq) return;
    const localWork = cached && (cached.pending || cached.request || cached.submission);
    if (session.status !== 'open' && state.current?.id !== id && !localWork) {
      upsertSession(session);
      closeSidebar(moveFocus);
      return;
    }
    if (state.current?.id !== id) hideToast();
    destroyView(); state.current = session; state.view = 'session';
    currentData = localWork ? cached.submission?.body.data ?? cached.data ?? cached.request?.body.data : session.result?.data ?? session.draft?.data ?? cached?.data ?? null;
    noteText = savedNote?.text ?? (session.status === 'open' && ['sketch', 'annotate'].includes(session.kind) ? drawingNote(currentData) : '');
    noteFields = Object.assign(Object.create(null), savedNote?.fields);
    noteRequest = savedNote?.request ?? null;
    let conflict = false;
    if (localWork) {
      draftVersion = cached.editVersion ?? (cached.pending ? 1 : 0);
      savedVersion = cached.syncedVersion ?? 0; localSavedVersion = draftVersion;
      pendingSave = cached.request || null; pendingDelivery = cached.submission || null;
      const baseline = pendingDelivery?.body.baseDraftVersion ?? cached.baseDraftVersion ?? 0;
      conflict = !pendingSave && !pendingDelivery && baseline !== (session.draftVersion || 0);
      session.draftVersion = baseline;
      if (session.status !== 'open' && !pendingDelivery) { localOnlyView = true; conflict = true; }
      if (conflict) draftBlocked = true;
    }
    if (options.remote) await persistWorking();
    await draftCache.put('__lastSession', { id, revision: session.revision, updatedAt: Date.now() });
    renderSession();
    rememberOpenedSession(id);
    renderList(); closeSidebar(moveFocus); renderSessionOffer();
    if (moveFocus) $('#session-title')?.focus({ preventScroll: true });
    if (pendingDelivery) { showPendingDelivery(); setTimeout(() => reconcileSubmission(true, observed).catch(whenError), 0); }
    else if (conflict) showDraftConflict(id);
    else if (session.status === 'open' && (pendingSave || draftVersion !== savedVersion)) saveTimer = setTimeout(saveDraftNow, 300);
  } catch (error) { whenError(error); } finally { state.loading = false; setSubmissionLock(); }
}


function setNotePanel(open, restore = true) {
  const panel = $('#note-panel'), trigger = $('#toggle-note');
  if (!panel || !trigger) return;
  panel.hidden = !open;
  trigger.setAttribute('aria-expanded', String(open));
  if (open) {
    closeToolPopovers();
    $('#close-note')?.focus({ preventScroll: true });
    syncOverlayViewport();
  }
  else if (restore) trigger.focus();
}

function closeToolPopovers(restoreFocus = false) {
  const panel = $('.tool-panel:not([hidden])');
  if (!panel) return;
  const bar = panel.parentElement;
  panel.hidden = true;
  const trigger = $('[data-tool-popover][aria-expanded="true"]', bar);
  trigger?.setAttribute('aria-expanded', 'false');
  if (restoreFocus) (trigger?.closest('[data-tool-panel="more"]') ? $('[data-tool-popover="more"]', bar) : trigger)?.focus({ preventScroll: true });
}

function outputNameOf(session) { return session.result?.outputName || session.outputName || session.title; }
function visibleTaskName(session) {
  return displayTitle(session.status === 'completed' && !localOnlyView ? outputNameOf(session) : session.title);
}

function updateTaskNames(names) {
  const session = state.current;
  session.title = names.title;
  session.outputName = names.outputName || undefined;
  $('#task-title-text').textContent = visibleTaskName(session);
  const output = $('#task-output-name'), outputRow = $('#task-output-row');
  if (output) output.textContent = displayTitle(outputNameOf(session));
  if (outputRow) outputRow.hidden = outputNameOf(session) === session.title;
  if (customFrame) customFrame.title = visibleTaskName(session);
}

function showTaskNames() {
  const session = state.current;
  if (session?.status !== 'open' || state.loading || pendingDelivery) return;
  const initial = { title: displayTitle(session.title), outputName: session.outputName ?? '' };
  dialog(`<div class="dialog-heading"><h2>${copy('Rename task')}</h2></div>
    <form id="task-names-form" class="stack-form" novalidate>
      <label>${copy('Task name')}<input name="title" maxlength="160" value="${esc(initial.title)}" required autofocus></label>
      <label>${copy('Output name')}<input name="outputName" maxlength="160" value="${esc(initial.outputName)}" ${copyAttr('placeholder', 'Use the task name by default')}></label>
      <p class="form-error" role="alert"></p>
      <button class="button primary" type="submit">${copy('Save')}</button>
    </form>`, el => {
    const form = $('#task-names-form', el), button = $('button', form), error = $('.form-error', form);
    form.elements.title.select();
    form.onsubmit = async event => {
      event.preventDefault();
      if (button.disabled) return;
      if (!form.elements.title.value.trim()) { error.textContent = t('Enter a task name.'); form.elements.title.focus(); return; }
      const changes = {};
      for (const field of ['title', 'outputName']) {
        const value = form.elements[field].value.trim();
        if (value !== initial[field]) changes[field] = value;
      }
      if (!Object.keys(changes).length) { el.close(); return; }
      button.disabled = true; error.textContent = '';
      try {
        const names = await api(`/api/sessions/${encodeURIComponent(session.id)}/names`, {
          method: 'PATCH', body: changes,
        });
        const summary = state.sessions.find(item => item.id === session.id);
        if (summary) Object.assign(summary, names);
        if (state.current?.id === session.id && state.current.status === 'open') updateTaskNames(names);
        renderList();
        if ($('#task-names-form', el) === form) el.close();
      } catch (err) { error.textContent = err.message; }
      finally { button.disabled = false; }
    };
  });
}

function renderTaskHeader(session) {
  const complete = session.status !== 'open';
  const heading = $('#task-heading'), actions = $('#task-actions');
  const name = `<span id="task-title-text">${esc(visibleTaskName(session))}</span>`;
  heading.hidden = actions.hidden = false;
  heading.innerHTML = `<h1 id="session-title" tabindex="-1" aria-labelledby="task-title-text">
    ${complete || session.ui?.rename === false ? name : `<button class="task-name-button" id="rename-task" type="button" ${copyAttr('title', 'Rename task')} aria-labelledby="task-title-text rename-task-label">
      ${name}${icon('pen')}<span class="sr-only" id="rename-task-label">${copy('Rename task')}</span>
    </button>`}
  </h1>`;
  const status = localOnlyView ? 'Local copy' : session.status === 'completed' ? 'Sent' : 'Closed';
  const noteLabel = session.ui?.panel?.title ? `aria-label="${esc(session.ui.panel.title)}"` : copyAttr('aria-label', 'Notes');
  actions.innerHTML = `
    ${session.ui?.panel === false ? '' : `<button class="icon-button task-details" id="toggle-note" type="button" ${noteLabel} aria-controls="note-panel" aria-expanded="${!$('#note-panel')?.hidden}">${icon('note')}<span id="note-count"></span></button>`}
    ${complete ? `<span class="button send-button sent" role="status">${copy(status)}</span>` : session.ui?.send === false ? '' : `<button class="button primary send-button" id="submit-session" type="button">${copy('Send')}</button>`}
  `;
  $('#rename-task')?.addEventListener('click', showTaskNames);
  $('#submit-session')?.addEventListener('click', submitCurrent);
  $('#toggle-note')?.addEventListener('click', () => setNotePanel($('#note-panel').hidden));
}

function renderSession() {
  const session = state.current;
  const drawing = session.kind === 'annotate' || session.kind === 'sketch';
  const shell = $('.app-shell');
  shell.classList.toggle('drawing-task', drawing);
  shell.classList.toggle('custom-task', session.kind === 'custom');
  $('#note-panel').hidden = true;
  $('#main').innerHTML = `<section class="session-view" aria-labelledby="session-title">
    <div id="session-banner" class="session-banner" hidden></div>
    <div id="session-content" class="session-content"></div>
    <div id="workspace-footer" class="workspace-footer" hidden></div>
  </section>`;
  $('#workspace-footer').addEventListener('click', suppressPalmClick, true);
  renderNotePanel(session);
  renderTaskHeader(session);
  renderNoteHistory();
  closeSidebar(false);
  if (drawing) renderDrawing(session);
  else if (session.kind === 'choice') renderChoices(session);
  else if (session.kind === 'controls') renderControls(session);
  else if (session.kind === 'custom') renderCustom(session).catch(whenError);
  renderWorkspaceToolbar(session);
  setSubmissionLock();
}

function renderNotePanel(session, preserve = false) {
  const panel = $('#note-panel'), options = session.ui?.panel;
  if (options === false) { panel.hidden = true; panel.innerHTML = ''; return; }
  const complete = session.status !== 'open';
  const fields = options?.fields || [], includeText = options?.notes ?? !fields.length;
  const drawing = ['annotate', 'sketch'].includes(session.kind);
  const submittedNote = drawing && complete ? drawingNote(session.result?.data) : '';
  const previousFields = preserve ? new Map($$('[data-field]', panel).map(input => [input.dataset.field, input])) : new Map();
  const fieldsHTML = fields.map(field => {
    const before = previousFields.get(field.id);
    const saved = noteFields[field.id];
    const value = saved?.type === field.type ? saved.value : before?.dataset.fieldType === field.type ? readField(field, before) : undefined;
    return renderField(field, value ?? field.value, 'note');
  }).join('');
  const description = options?.text?.trim();
  const activate = state.role === 'admin' && !complete && (options?.actions?.includes('activate') ?? true);
  panel.innerHTML = `<div class="note-panel-header"><h2 id="note-title">${options?.title ? esc(options.title) : copy('Notes')}</h2><button class="icon-button" id="close-note" type="button" ${copyAttr('aria-label', 'Close notes')}>${icon('close')}</button></div>
    <div class="setting-item" id="task-output-row"${outputNameOf(session) === session.title ? ' hidden' : ''}>${copy('Output name')}<strong id="task-output-name">${esc(displayTitle(outputNameOf(session)))}</strong></div>
    ${description ? `<p class="note-context">${esc(description)}</p>` : ''}
    ${options?.image ? `<img class="panel-image" ${copyAttr('alt', 'Reference image')} src="${esc(options.image)}">` : ''}
    ${submittedNote ? `<p class="submitted-note">${esc(submittedNote)}</p>` : ''}
    <div class="note-history" id="note-history"></div>
    ${!complete && (includeText || fields.length) ? `<form id="note-form" novalidate>
      ${fieldsHTML ? `<div class="note-fields">${fieldsHTML}</div>` : ''}
      ${includeText ? `<textarea id="note-input" ${copyAttr('placeholder', 'Add a note')} ${copyAttr('aria-label', 'Notes')} rows="2" maxlength="8000">${esc(noteText)}</textarea>` : ''}
      <p class="form-error" id="note-error" role="alert"></p>
      <button class="button tonal" type="submit">${copy('Add')}</button>
    </form>` : ''}
    <footer class="task-panel-actions" id="note-actions">
      ${activate ? `<button class="quiet-button" id="activate-session" type="button">${icon('tablet')}${copy('Push to device')}</button>` : ''}
      <button class="quiet-button" id="download-result" type="button">${icon('download')}${copy('Download')}</button>
    </footer>`;
  updateNoteDownload(session);
  $('#download-result').addEventListener('click', downloadResult);
  $('#activate-session')?.addEventListener('click', async () => {
    try { await api(`/api/sessions/${session.id}/activate`, { method: 'POST', body: {} }); toast('Pushed to device'); }
    catch (error) { whenError(error); }
  });
  $('#close-note').onclick = () => setNotePanel(false);
  $('#note-form')?.addEventListener('submit', sendNote);
  function saveFieldDraft(event) {
    const element = event.target;
    if (element.id === 'note-input') noteText = element.value;
    else {
      const field = fields.find(item => item.id === element.dataset.field);
      if (!field) return;
      const value = field.type === 'number' ? element.value : readField(field, element);
      const defaultValue = field.type === 'number' ? String(field.value) : field.value;
      if (value === defaultValue) delete noteFields[field.id];
      else noteFields[field.id] = { type: field.type, value };
      if (field.type === 'range') updateRangeLabel(element, value);
    }
    clearTimeout(noteSaveTimer);
    noteSaveTimer = setTimeout(persistNoteDraft, 240);
  }
  $('#note-form')?.addEventListener('input', saveFieldDraft);
  $('#note-form')?.addEventListener('change', saveFieldDraft);
  bindSelects(panel);
}

function drawingNote(data) {
  return typeof data?.text === 'string' ? data.text : '';
}

function drawingDataWithNote(data) {
  const note = drawingNote(currentData);
  return note ? { ...data, text: note } : data;
}

function noteDraftKey(session) { return `${session.id}:${session.revision}:note`; }

async function persistNoteDraft() {
  clearTimeout(noteSaveTimer);
  const session = state.current;
  if (!session || session.status !== 'open') return true;
  const key = noteDraftKey(session);
  if (!noteText && !Object.keys(noteFields).length && !noteRequest) return draftCache.remove(key);
  return draftCache.put(key, { text: noteText, fields: noteFields, request: noteRequest, updatedAt: Date.now() });
}

function renderDrawing(session) {
  const config = session.config, readOnly = session.status !== 'open';
  $('#session-content').innerHTML = '<div class="drawing-stage" id="drawing-stage"></div>';
  const stage = $('#drawing-stage');
  stage.addEventListener('pointerdown', event => {
    if (event.pointerType === 'touch' && !surface.acceptsTouch(event)) return;
    closeToolPopovers();
    if (!$('#note-panel')?.hidden) setNotePanel(false, false);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) stage.addEventListener(type, renderSessionOffer);
  surface = new DrawingSurface(stage, config, currentData || {}, {
    readOnly,
    copyChangeData: false,
    fitMode: session.kind === 'sketch' && config.width >= config.height && !readOnly && !currentData?.strokes?.length && !hasContentZoom(session) ? 'fill' : 'fit',
    onChange: data => {
      currentData = drawingDataWithNote(data); changed();
      const summary = state.sessions.find(item => item.id === session.id);
      if ((summary?.uiVersion || 0) > (session.uiVersion || 0)) scheduleRefresh();
    },
    onView: ({ canUndo, canRedo, fitMode }) => {
      const undo = $('#undo'), redo = $('#redo');
      if (undo) undo.disabled = !canUndo;
      if (redo) redo.disabled = !canRedo;
      $('#fit-canvas')?.setAttribute('aria-pressed', String(fitMode === 'fit'));
      $('#fill-canvas')?.setAttribute('aria-pressed', String(fitMode === 'fill'));
      updateZoomControls();
    },
    onError: message => showBanner(message, 'warning'),
  });
  surface.overlay.setAttribute('aria-label', t('Writing area'));
  currentData = drawingDataWithNote(surface.getData());
  if (readOnly) surface.setTool('pan');
}

const defaultDrawingToolbar = {
  primary: ['pen', 'marker', 'eraser', 'arrow', 'colors', 'width', 'undo', 'pan'],
  more: ['finger', 'rectangle', 'redo', 'fit', 'clear'],
};
const viewControls = ['pan', 'fit', 'zoom'];
const inkTools = ['pen', 'marker', 'arrow', 'rectangle'];
const isInkTool = tool => inkTools.includes(tool);

function hasContentZoom(session) {
  const toolbar = session.ui?.toolbar;
  return ['primary', 'more', 'header', 'footer'].some(area => toolbar?.[area]?.includes('zoom'));
}

function updateNoteDownload(session) {
  const button = $('#download-result');
  if (!button) return;
  const { download, panel } = session.ui ?? {};
  button.hidden = !(download ?? (panel?.actions?.includes('download') ?? true));
  $('#note-actions').hidden = button.hidden && !$('#activate-session');
}

const zoomLevels = [.25, .33, .5, .67, .8, .9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5, 6, 8];
function zoomLimits() { return surface ? [.25, 8] : [.5, 2]; }

function updateZoomControls() {
  const value = $('#content-zoom-reset');
  if (!value) return;
  const zoom = surface?.zoom ?? customView?.layoutScale ?? 1, [min, max] = zoomLimits();
  const locked = state.loading || pendingSubmission || !!pendingDelivery || (!surface && !customView);
  value.textContent = `${Math.round(zoom * 100)}%`;
  value.disabled = locked;
  $('#content-zoom-out').disabled = locked || zoom <= min;
  $('#content-zoom-in').disabled = locked || zoom >= max;
}

function setContentZoom(zoom, reset = false) {
  if (surface?.penDown || surface?.dirty) return;
  if (surface) {
    if (reset) surface.fit(); else surface.resizePaper(zoom);
  } else if (customView) {
    customView.setLayoutScale(zoom);
    updateZoomControls();
  }
}

function stepContentZoom(direction) {
  const current = surface?.zoom ?? customView?.layoutScale ?? 1, [min, max] = zoomLimits();
  const next = direction > 0 ? zoomLevels.find(level => level > current + .001) : zoomLevels.findLast(level => level < current - .001);
  if (next !== undefined) setContentZoom(Math.max(min, Math.min(max, next)));
}

function toolbarItems(session) {
  const drawing = ['annotate', 'sketch'].includes(session.kind);
  const readOnly = session.status !== 'open';
  const tools = session.config.tools || [];
  const choices = session.ui?.toolbar ?? (drawing ? defaultDrawingToolbar : { primary: [], more: [] });
  const visible = item => {
    if (typeof item !== 'string') return !readOnly;
    if (item === 'zoom') return drawing || session.kind === 'custom';
    if (!drawing || (readOnly && !viewControls.includes(item))) return false;
    if (labels[item]) return tools.includes(item) || (readOnly && item === 'pan');
    if (item === 'finger') return !session.config.penOnly && !!navigator.maxTouchPoints && tools.some(tool => tool !== 'pan');
    return true;
  };
  // Earlier clients put zoom in primary to request the dedicated bottom control.
  const legacyZoom = choices.footer === undefined && choices.primary.includes('zoom');
  return {
    primary: choices.primary.filter(item => (!legacyZoom || item !== 'zoom') && visible(item)),
    more: choices.more.filter(visible),
    footer: (choices.footer ?? (legacyZoom ? ['zoom'] : [])).filter(visible),
    header: (choices.header ?? []).filter(visible),
  };
}

function renderWorkspaceToolbar(session) {
  toolbarResizeObserver?.disconnect();
  layoutToolbar = null;
  const { primary, more, footer, header: configuredHeader } = toolbarItems(session);
  const all = [...primary, ...more, ...footer, ...configuredHeader];
  const writingTool = item => typeof item === 'string' && item !== 'zoom';
  const inkOptions = all.some(isInkTool) ? ['width', 'colors'].filter(item => all.includes(item)) : [];
  const separateStyle = item => !inkOptions.includes(item);
  const mainTools = ['pen', 'marker', 'eraser', 'arrow'].filter(item => primary.includes(item) || (item !== 'arrow' && more.includes(item)));
  const contextualTools = item => !writingTool(item) && separateStyle(item);
  const headerTools = [...mainTools, ...primary.filter(item => writingTool(item) && separateStyle(item) && !mainTools.includes(item)),
    ...configuredHeader.filter(separateStyle)];
  const undoIndex = headerTools.indexOf('undo'), panIndex = headerTools.indexOf('pan');
  if (undoIndex >= 0 && panIndex >= 0 && undoIndex !== panIndex - 1) {
    headerTools.splice(undoIndex, 1);
    headerTools.splice(headerTools.indexOf('pan'), 0, 'undo');
  }
  const moreWriting = more.filter(item => writingTool(item) && separateStyle(item) && !mainTools.includes(item));
  const header = $('.app-header');
  header.classList.toggle('has-task-tools', Boolean(headerTools.length || moreWriting.length));
  if (customView && customView.layoutScale !== 1 && !all.includes('zoom')) setContentZoom(1);

  const colors = drawingColors(session.config.colors);
  const palette = () => `<div class="tool-group color-group" role="group" ${copyAttr('aria-label', 'Ink color')}>
    ${colors.map(color => `<button class="color-button" data-color="${esc(color)}" type="button" style="--swatch:${esc(color)}" aria-label="${esc(t('Color {color}', { color }))}" aria-pressed="false"><span></span></button>`).join('')}
  </div>`;
  const fixedWidth = all.includes('pen') && session.config.pressure !== false ?
    `<label class="fixed-pen-width" hidden>${copy('Ballpoint pen')}<input type="checkbox" data-fixed-pen-width></label>` : '';
  const widthPanel = () => `<div class="stroke-settings"><label class="stroke-width">${copy('Stroke width')}<span class="stroke-value" aria-hidden="true"></span><input type="range" data-stroke-width></label>${fixedWidth}</div>`;
  const toolLabel = name => `<span class="tool-label" data-copy="${esc(name)}">${esc(t(name))}</span>`;
  const toolButton = (attrs, name, glyph, trailing = '') => `<button class="tool-button" type="button" ${attrs} ${copyAttr('aria-label', name)} ${copyAttr('title', name)}>${icon(glyph)}${toolLabel(name)}${trailing}</button>`;
  const zoom = () => `<div id="content-zoom" class="tool-group content-zoom" role="group" ${copyAttr('aria-label', 'Zoom content')}>
    ${toolButton('id="content-zoom-out"', 'Zoom out', 'minus')}
    <button class="zoom-reset" id="content-zoom-reset" type="button" ${copyAttr('aria-label', 'Reset zoom')} ${copyAttr('title', 'Reset zoom')}>100%</button>
    ${toolButton('id="content-zoom-in"', 'Zoom in', 'plus')}
  </div>`;
  function itemMarkup(item, popoverButton, secondary = false) {
    if (typeof item !== 'string') return `<button class="tool-button text-tool" type="button" data-workspace-action="${esc(item.id)}" title="${esc(item.label)}">${esc(item.label)}</button>`;
    if (isInkTool(item) && inkOptions.length) {
      const swatch = inkOptions.includes('colors') ? '<span class="ink-swatch" aria-hidden="true"></span>' : '';
      return popoverButton('ink', labels[item], icon(item) + swatch, `data-tool="${item}" aria-pressed="false"`);
    }
    if (labels[item]) return toolButton(`data-tool="${item}" aria-pressed="false"`, labels[item], item);
    switch (item) {
      case 'colors': return secondary ? palette() : popoverButton('colors', 'Ink color', '<span id="pen-swatch" class="pen-swatch"></span>');
      case 'width': return secondary ? widthPanel() : popoverButton('width', 'Stroke width', `${icon('width')}<span id="pen-width" class="pen-width"></span>`);
      case 'finger': return toolButton('id="finger-draw" aria-pressed="false"', 'Draw with finger', 'finger', icon('check', 'tool-toggle-check'));
      case 'undo': return toolButton('id="undo" disabled', 'Undo', 'undo');
      case 'redo': return toolButton('id="redo" disabled', 'Redo', 'redo');
      case 'fit': return `<div class="fit-options" role="group" ${copyAttr('aria-label', 'Fit canvas')}><button class="quiet-button" id="fit-canvas" type="button" aria-pressed="false">${copy('Fit')}</button><button class="quiet-button" id="fill-canvas" type="button" aria-pressed="false">${copy('Fill')}</button></div>`;
      case 'zoom': return zoom();
      case 'clear': return `<button class="quiet-button danger" id="clear-canvas" type="button">${icon('trash')}${copy('Clear strokes')}</button>`;
      default: return '';
    }
  }
  function renderArea(container, items, secondary, suffix = '') {
    container.hidden = !items.length && !secondary.length;
    if (container.hidden) { container.innerHTML = ''; return null; }
    const panelId = `tool-popover${suffix}`;
    const popoverButton = (key, name, item, attrs = '') => `<button class="tool-button" type="button" ${attrs} data-tool-popover="${key}" ${copyAttr('aria-label', name)} aria-expanded="false" aria-controls="${panelId}" ${copyAttr('title', name)}>${item}${toolLabel(name)}</button>`;
    container.innerHTML = `<div class="drawing-toolbar" role="group" ${copyAttr('aria-label', suffix === '-footer' ? 'Footer tools' : 'Task tools')}>
      <div class="toolbar-strip">
        <div class="toolbar-primary">${items.map(item => itemMarkup(item, popoverButton)).join('')}</div>
        ${popoverButton('more', 'More tools', icon('more'), `id="more-tools${suffix}" hidden`)}
      </div>
      <div class="tool-panel" id="${panelId}" hidden>
        <div class="toolbar-more" data-tool-panel="more" hidden><div class="toolbar-overflow"></div>${secondary.map(item => itemMarkup(item, popoverButton, true)).join('')}</div>
        ${inkOptions.length && [...items, ...secondary].some(isInkTool) ? `<div class="ink-panel" data-tool-panel="ink" hidden>${inkOptions.includes('width') ? widthPanel() : ''}${inkOptions.includes('colors') ? palette() : ''}</div>` : ''}
        ${items.includes('colors') ? `<div data-tool-panel="colors" hidden>${palette()}</div>` : ''}
        ${items.includes('width') ? `<div data-tool-panel="width" hidden>${widthPanel()}</div>` : ''}
      </div>
    </div>`;
    const bar = $('.drawing-toolbar', container), strip = $('.toolbar-primary', container);
    const band = $('.toolbar-strip', container), overflow = $('.toolbar-overflow', container);
    const moreButton = $('[data-tool-popover="more"]', container);
    const panel = $('.tool-panel', container), entries = [...strip.children];
    const pinned = container.id === 'writing-tools' ? entries.findIndex(entry => entry.id === 'undo') : -1;

    function positionPanel() {
      const trigger = $('[data-tool-popover][aria-expanded="true"]', bar);
      if (panel.hidden || !trigger) return;
      const anchor = trigger.closest('[data-tool-panel="more"]') ? moreButton : trigger;
      const { left, right, bottom } = header.getBoundingClientRect();
      const bandRect = bar.getBoundingClientRect();
      const rect = anchor.getBoundingClientRect();
      const width = panel.offsetWidth * shellScale, inset = 8 * shellScale;
      const target = Math.max(left + inset, Math.min((rect.left + rect.right - width) / 2, right - width - inset));
      panel.style.left = `${(target - bandRect.left) / shellScale}px`;
      if (container.id === 'writing-tools') panel.style.top = `${(bottom - bandRect.top) / shellScale + 6}px`;
    }

    function layout() {
      if (!bar.isConnected || !bar.clientWidth) return;
      const focus = document.activeElement;
      if (overflow.childElementCount) strip.append(...entries);
      const bandStyle = getComputedStyle(band);
      const available = bar.clientWidth - parseFloat(bandStyle.paddingLeft) - parseFloat(bandStyle.paddingRight);
      const gap = parseFloat(getComputedStyle(strip).columnGap) || 0;
      const bandGap = parseFloat(bandStyle.columnGap) || 0;
      const widths = entries.map(entry => entry.getBoundingClientRect().width / shellScale);
      moreButton.hidden = !secondary.length && widths.reduce((sum, width) => sum + width, 0) + Math.max(0, widths.length - 1) * gap <= available;
      let remaining = available - (moreButton.hidden ? 0 : moreButton.getBoundingClientRect().width / shellScale + (widths.length ? bandGap : 0));
      const visible = new Set();
      function fit(index) {
        const used = widths[index] + (visible.size ? gap : 0);
        if (used > remaining) return false;
        remaining -= used;
        visible.add(index);
        return true;
      }
      if (pinned >= 0) fit(pinned);
      for (let index = 0; index < entries.length; index++) {
        if (!visible.has(index) && !fit(index)) break;
      }
      if (visible.size < entries.length) overflow.append(...entries.filter((_, index) => !visible.has(index)));
      if (moreButton.hidden && !panel.hidden && panel.dataset.active === 'more') closeToolPopovers();
      else positionPanel();
      if (focus && document.activeElement !== focus && container.contains(focus)) {
        (focus.closest('[hidden]') ? moreButton : focus).focus({ preventScroll: true });
      }
    }

    for (const button of $$('[data-tool-popover]', container)) {
      button.addEventListener('click', () => {
        const id = button.dataset.toolPopover;
        if (id === 'ink' && surface?.tool !== button.dataset.tool) return;
        const wasOpen = !panel.hidden && panel.dataset.active === id;
        closeToolPopovers();
        if (wasOpen) return;
        panel.dataset.active = id;
        panel.hidden = false;
        for (const item of $$('[data-tool-panel]', panel)) item.hidden = item.dataset.toolPanel !== id;
        button.setAttribute('aria-expanded', 'true');
        positionPanel();
        $('[data-tool-panel]:not([hidden]) :is(button:not(:disabled), input)', panel)?.focus({ preventScroll: true });
      });
    }
    return { bar, layout };
  }

  const areas = [
    renderArea($('#writing-tools'), headerTools, moreWriting),
    renderArea($('#agent-toolbar'), primary.filter(contextualTools), more.filter(contextualTools), '-agent'),
    renderArea($('#workspace-footer'), footer.filter(separateStyle), [], '-footer'),
  ].filter(Boolean);
  if (!areas.length) return;
  layoutToolbar = () => { for (const area of areas) area.layout(); };
  layoutToolbar();
  if (typeof ResizeObserver === 'function') {
    toolbarResizeObserver = new ResizeObserver(layoutToolbar);
    for (const { bar } of areas) toolbarResizeObserver.observe(bar);
  }
  document.fonts?.ready.then(layoutToolbar);

  for (const button of $$('[data-workspace-action]')) button.onclick = async () => {
    closeToolPopovers(true);
    if (state.loading || pendingDelivery || state.current !== session) return;
    try {
      const action = { id: button.dataset.workspaceAction };
      await sendEvent('workspace.action', action, session);
      if (state.current === session && session.status === 'open' && customFrame) {
        customFrame.contentWindow?.postMessage({ bridge: 'touchbridge/1', channel: customChannel, kind: 'action', action }, '*');
      }
    } catch (err) { whenError(err); }
  };
  $('#content-zoom-out')?.addEventListener('click', () => stepContentZoom(-1));
  $('#content-zoom-in')?.addEventListener('click', () => stepContentZoom(1));
  $('#content-zoom-reset')?.addEventListener('click', () => setContentZoom(1, true));
  updateZoomControls();
  if (!surface) return;

  const setPressed = (button, selected) => {
    if (!button) return;
    button.classList.toggle('active', selected);
    button.setAttribute('aria-pressed', String(selected));
  };
  const tools = $$('[data-tool]'), swatches = $$('[data-color]'), widths = $$('[data-stroke-width]');
  const fixedWidths = $$('[data-fixed-pen-width]');
  const refreshWidth = () => {
    for (const input of widths) {
      input.value = surface.lineWidth;
      input.previousElementSibling.textContent = input.value;
      const progress = (input.valueAsNumber - Number(input.min)) / (Number(input.max) - Number(input.min));
      input.style.setProperty('--stroke-progress', `${progress * 100}%`);
    }
    const width = $('#pen-width'); if (width) width.textContent = String(surface.lineWidth);
  };
  const refreshStyle = () => {
    for (const button of tools) {
      setPressed(button, button.dataset.tool === surface.tool);
      $('.ink-swatch', button)?.style.setProperty('--swatch', surface.styleFor(button.dataset.tool).color);
    }
    for (const button of swatches) setPressed(button, button.dataset.color === surface.color);
    for (const input of widths) {
      const highlighter = surface.tool === 'marker';
      input.min = highlighter ? 5 : 1;
      input.max = highlighter ? 60 : 12;
      input.step = highlighter ? 1 : .5;
    }
    for (const input of fixedWidths) {
      input.parentElement.hidden = surface.tool !== 'pen';
      input.checked = surface.fixedPenWidth;
    }
    refreshWidth();
    setPressed($('#finger-draw'), surface.fingerDraw);
    $('#pen-swatch')?.style.setProperty('--swatch', surface.color);
  };
  for (const button of tools) button.addEventListener('click', () => {
    const opensInk = button.dataset.toolPopover === 'ink';
    if (opensInk && surface.tool === button.dataset.tool) return;
    surface.setTool(button.dataset.tool); refreshStyle();
    if (!(opensInk && button.closest('[data-tool-panel="more"]'))) closeToolPopovers();
  });
  for (const button of swatches) button.onclick = () => {
    surface.setColor(button.dataset.color); refreshStyle();
    if (button.closest('[data-tool-panel="colors"]')) closeToolPopovers(true);
  };
  for (const input of fixedWidths) input.onchange = () => {
    surface.setFixedPenWidth(input.checked);
    refreshStyle();
  };
  for (const input of widths) {
    let drag;
    const applyWidth = () => {
      if (surface.lineWidth === input.valueAsNumber) return;
      surface.setWidth(input.valueAsNumber);
      refreshWidth();
    };
    const move = event => {
      if (drag?.id !== event.pointerId) return;
      const ratio = Math.max(0, Math.min(1, (event.clientX - drag.left) / drag.width));
      const min = Number(input.min), max = Number(input.max), step = Number(input.step);
      input.value = min + Math.round(ratio * (max - min) / step) * step;
      applyWidth();
    };
    input.addEventListener('input', applyWidth);
    input.addEventListener('pointerdown', event => {
      if (drag || surface.penDown || (event.pointerType === 'mouse' && event.button !== 0)) return;
      event.preventDefault();
      const { left, width } = input.getBoundingClientRect();
      const inset = 10 * shellScale;
      drag = { id: event.pointerId, left: left + inset, width: Math.max(shellScale, width - 2 * inset) };
      input.focus({ preventScroll: true });
      try { input.setPointerCapture(event.pointerId); } catch { /* The pointer may have ended before capture. */ }
      move(event);
    });
    input.addEventListener('pointermove', move);
    input.addEventListener('pointerup', event => {
      move(event);
      if (drag?.id === event.pointerId) drag = null;
    });
    for (const type of ['pointercancel', 'lostpointercapture']) input.addEventListener(type, event => {
      if (drag?.id === event.pointerId) drag = null;
    });
  }
  $('#finger-draw')?.addEventListener('click', () => { surface.setFingerDraw(!surface.fingerDraw); refreshStyle(); });
  $('#clear-canvas')?.addEventListener('click', () => { surface.clear(); closeToolPopovers(true); });
  $('#undo')?.addEventListener('click', () => surface.undo());
  $('#redo')?.addEventListener('click', () => surface.redo());
  $('#fit-canvas')?.addEventListener('click', () => { surface.fit(); closeToolPopovers(true); });
  $('#fill-canvas')?.addEventListener('click', () => { surface.fit('fill'); closeToolPopovers(true); });
  refreshStyle(); surface.notifyView();
}

function renderChoices(session) {
  const config = session.config, selected = new Set(currentData?.selected || []), readOnly = session.status !== 'open';
  currentData = { selected: [...selected], note: currentData?.note || '' };
  $('#session-content').innerHTML = `<div class="choice-view"><p class="choice-status" id="selected-count" role="status" aria-live="polite"></p><div class="choice-grid">${config.options.map(o => `<button class="choice-card ${selected.has(o.id) ? 'selected' : ''}" data-choice="${esc(o.id)}" aria-pressed="${selected.has(o.id)}" ${readOnly ? 'disabled' : ''}>${o.image ? `<div class="choice-image"><img src="${esc(o.image)}" alt="${esc(o.label)}" loading="lazy"></div>` : ''}<div class="choice-copy"><span class="choice-check">${icon('check')}</span><h2>${esc(o.label)}</h2>${o.description ? `<p>${esc(o.description)}</p>` : ''}</div></button>`).join('')}</div><label class="inline-note-label">${copy('Reason (optional)')}<textarea id="choice-note" rows="2" ${copyAttr('placeholder', 'Add a short explanation…')} ${readOnly ? 'readonly' : ''}>${esc(currentData.note)}</textarea></label></div>`;
  const update = () => { currentData.selected = [...selected]; updateChoiceCount(); $$('[data-choice]').forEach(b => { b.classList.toggle('selected', selected.has(b.dataset.choice)); b.setAttribute('aria-pressed', String(selected.has(b.dataset.choice))); }); };
  $$('[data-choice]').forEach(b => b.onclick = () => { const had = selected.has(b.dataset.choice); if (!config.multiple) selected.clear(); if (!had) selected.add(b.dataset.choice); else selected.delete(b.dataset.choice); update(); changed(); });
  $('#choice-note').oninput = e => { currentData.note = e.target.value; changed(); }; update();
}
function updateChoiceCount() {
  const status = $('#selected-count'), count = currentData?.selected?.length;
  if (status) status.textContent = count ? t('Selected: {count}', { count }) : '';
}
function fieldValue(field, saved) {
  if (Object.hasOwn(saved, field.id)) return saved[field.id];
  if (field.value !== undefined) return field.value;
  return field.type === 'toggle' ? false : ['range', 'number'].includes(field.type) ? field.min ?? 0 : field.type === 'select' ? field.options?.[0]?.value ?? '' : '';
}
function renderField(field, value, prefix, readOnly = false) {
  const id = esc(`${prefix}-${field.id}`), label = esc(field.label), disabled = readOnly ? 'disabled' : '';
  const fieldAttrs = `id="${id}" data-field="${esc(field.id)}" data-field-type="${field.type}" ${disabled}`;
  const rangeAttrs = `min="${field.min}" max="${field.max}" step="${field.step}"`;
  let input;
  if (field.type === 'range') {
    input = `<div class="range-heading"><label for="${id}">${label}</label><output id="${id}-output">${esc(value)}</output></div>
      <input ${fieldAttrs} type="range" ${rangeAttrs} value="${esc(value)}">
      <div class="range-limits"><span>${field.min}</span><span>${field.max}</span></div>`;
  } else if (field.type === 'toggle') {
    input = `<label class="toggle-row" for="${id}"><span>${label}</span><input ${fieldAttrs} type="checkbox"${value ? ' checked' : ''}></label>`;
  } else if (field.type === 'select') {
    input = `<div class="field-label" id="${id}-label">${label}</div>${selectControl(`${prefix}-${field.id}`, `${prefix}-${field.id}-label`, field.options, value, { disabled: readOnly, field: field.id })}`;
  } else if (field.type === 'button') {
    input = `<button class="button secondary" type="button" ${fieldAttrs}>${label}</button>`;
  } else {
    const numberAttrs = field.type === 'number' ? `type="number" inputmode="decimal" ${rangeAttrs}` : 'type="text" maxlength="8000"';
    input = `<label for="${id}">${label}</label><input ${fieldAttrs} ${numberAttrs} value="${esc(value)}" placeholder="${esc(field.placeholder || '')}">`;
  }
  return `<div class="control-row">${input}</div>`;
}

function readField(field, element, final = false) {
  if (field.type === 'toggle') return element.checked;
  if (field.type === 'range') return Number(element.value);
  if (field.type !== 'number') return element.value;
  const value = Number(element.value);
  if (!element.value || !Number.isFinite(value)) return undefined;
  if (value >= field.min && value <= field.max) return value;
  if (!final) return undefined;
  const bounded = Math.min(field.max, Math.max(field.min, value));
  element.value = bounded;
  return bounded;
}

function updateRangeLabel(element, value) {
  const output = document.getElementById(`${element.id}-output`);
  if (output) output.textContent = value;
}

function renderControls(session) {
  const fields = session.config.fields || [], values = Object.create(null), saved = currentData?.values || {}, readOnly = session.status !== 'open';
  for (const field of fields) if (field.type !== 'button') values[field.id] = fieldValue(field, saved);
  currentData = { values, note: currentData?.note || '' };
  const content = $('#session-content');
  content.innerHTML = `<div class="controls-view"><div class="controls-grid">${fields.map(field => renderField(field, values[field.id], 'control', readOnly)).join('')}</div></div>`;
  bindSelects(content);
  if (readOnly) return;
  const byId = new Map(fields.map(field => [field.id, field]));
  for (const element of $$('[data-field]', content)) {
    const field = byId.get(element.dataset.field);
    let timer;
    const publish = () => sendEvent(field.type === 'button' ? 'control.action' : 'control.change', { id: field.id, value: values[field.id] ?? null, values: { ...values } }, session).catch(whenError);
    if (field.type === 'button') element.onclick = publish;
    else {
      const update = final => {
        const value = readField(field, element, final);
        if (value === undefined) return;
        values[field.id] = value;
        if (field.type === 'range') updateRangeLabel(element, value);
        changed();
        if (final) { clearTimeout(timer); controlTimers.delete(timer); timer = null; publish(); }
        else if (!timer) { timer = setTimeout(() => { controlTimers.delete(timer); timer = null; publish(); }, 120); controlTimers.add(timer); }
      };
      element.oninput = () => update(false); element.onchange = () => update(true);
    }
  }
}

async function renderCustom(session) {
  const seq = sessionOpenSeq;
  $('#session-content').innerHTML = `<div class="custom-loading">${copy('Opening page…')}</div>`;
  if (!sdkText) { const r = await fetch('/bridge-sdk.js', { credentials: 'same-origin' }); if (!r.ok) throw new Error('Could not load the interactive page.'); sdkText = await r.text(); }
  if (seq !== sessionOpenSeq || state.current?.id !== session.id) return;
  customChannel = uid(); customDraft = currentData; customFrame = document.createElement('iframe');
  customFrame.className = 'custom-frame'; customFrame.title = displayTitle(session.title); customFrame.setAttribute('sandbox', 'allow-scripts');
  customFrame.setAttribute('referrerpolicy', 'no-referrer');
  const csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  const documentText = new DOMParser().parseFromString(session.config.html || `<p>${esc(t('Empty interactive page'))}</p>`, 'text/html');
  const meta = documentText.createElement('meta'); meta.setAttribute('http-equiv', 'Content-Security-Policy'); meta.content = csp;
  const style = documentText.createElement('style');
  style.textContent = `html, body { touch-action: pan-x pan-y; } html { overscroll-behavior: contain; }
    :is(button, a[href], select, summary, input[type="button"], input[type="submit"], input[type="reset"],
        input[type="radio"], input[type="checkbox"], [role="button"], [role="tab"], [role="radio"], [role="switch"],
        label:has(input:is([type="radio"], [type="checkbox"]))) { touch-action: none !important; }`;
  const script = documentText.createElement('script'); script.textContent = `window.__TOUCHBRIDGE_CHANNEL__=${JSON.stringify(customChannel)};\n${sdkText}`;
  documentText.head.prepend(meta, style, script);
  customFrame.srcdoc = '<!doctype html>\n' + documentText.documentElement.outerHTML;
  const viewport = document.createElement('div');
  viewport.className = 'custom-viewport';
  viewport.append(customFrame);
  $('#session-content').replaceChildren(viewport);
  const frame = customFrame, channel = customChannel;
  customView = new EmbeddedViewport(viewport, frame, magnified => {
    frame.contentWindow?.postMessage({ bridge: 'touchbridge/1', channel, kind: 'viewport-state', magnified }, '*');
  });
  updateZoomControls();
}

function requestCustomSubmission() {
  if (!customReady || !customFrame?.contentWindow) throw new Error('Opening page…');
  const frame = customFrame.contentWindow, id = uid();
  return new Promise((resolve, reject) => {
    const finish = (error, data) => {
      clearTimeout(timer);
      preparingSubmission = null;
      if (error) reject(error);
      else resolve(data);
    };
    const timer = setTimeout(() => finish(new Error('The interactive page is not responding. Try sending again shortly.')), 5000);
    preparingSubmission = { id, finish };
    setSubmissionLock();
    try { frame.postMessage({ bridge: 'touchbridge/1', channel: customChannel, kind: 'prepare-submit', id }, '*'); }
    catch (error) { finish(error); }
  });
}
window.addEventListener('message', async event => {
  if (!customFrame || event.source !== customFrame.contentWindow) return;
  const m = event.data;
  if (!m || m.bridge !== 'touchbridge/1' || m.channel !== customChannel) return;
  if (m.kind === 'viewport') { customView?.handle(m); return; }
  try { if (JSON.stringify(m).length > 1024 * 1024) return; } catch { return; }
  const reply = data => { if (customFrame?.contentWindow === event.source) event.source.postMessage({ bridge: 'touchbridge/1', channel: m.channel, ...data }, '*'); };
  if (m.kind === 'ready') {
    reply({ kind: 'init', state: state.current.config.initialState ?? {}, draft: customDraft, session: { id: state.current.id, revision: state.current.revision, title: state.current.title, status: state.current.status } });
    customReady = true;
    return;
  }
  if (m.kind === 'prepared-submit') {
    const pending = preparingSubmission;
    if (!pending || m.id !== pending.id) return;
    if (m.useDraft === true) pending.finish(null, customDraft ?? {});
    else if (m.data && typeof m.data === 'object' && !Array.isArray(m.data)) pending.finish(null, m.data);
    else pending.finish(new Error(typeof m.error === 'string' && m.error ? m.error.slice(0, 300) :
      m.data === null ? 'Select an option first.' : 'The interactive page could not prepare its result.'));
    return;
  }
  if (m.kind !== 'request' || typeof m.id !== 'string') return;
  if (customRequests.has(m.id)) { reply(await customRequests.get(m.id)); return; }
  const task = (async () => {
    try {
      if (state.current?.status !== 'open') throw new Error('This task has ended.');
      if (pendingDelivery && m.method !== 'submit') throw new Error('Wait for confirmation of the previous send before editing.');
      let value;
      if (m.method === 'emit') { if (typeof m.type !== 'string' || !m.type || m.type.length > 100) throw new Error('Invalid event name.'); value = await sendEvent(m.type, m.data); }
      else if (m.method === 'saveDraft') { currentData = customDraft = m.data; changed(); value = await saveDraftNow(true); }
      else if (m.method === 'submit') {
        if (preparingSubmission) throw new Error('Sending. Please wait.');
        value = await submitData(m.data);
      }
      else throw new Error('Unsupported interaction request.');
      return { kind: 'response', id: m.id, ok: true, value };
    } catch (error) { return { kind: 'response', id: m.id, ok: false, error: { message: t(error.message), code: error.code || 'request_failed' } }; }
  })();
  customRequests.set(m.id, task); if (customRequests.size > 200) customRequests.delete(customRequests.keys().next().value);
  reply(await task);
});

function workingRecord() {
  return { data: pendingDelivery || (pendingSave && draftVersion === pendingSave.localVersion) ? null : currentData, pending: draftVersion !== savedVersion, baseDraftVersion: state.current?.draftVersion || 0,
    editVersion: draftVersion, syncedVersion: savedVersion, request: pendingSave, submission: pendingDelivery, updatedAt: Date.now() };
}
async function persistWorking() {
  clearTimeout(localDraftTimer); localDraftTimer = null;
  const session = state.current; if (!session) return false;
  const id = session.id, revision = session.revision, version = draftVersion;
  const ok = await draftCache.put(`${id}:${revision}`, workingRecord());
  if (state.current?.id === id && state.current.revision === revision) {
    if (ok) { localSavedVersion = Math.max(localSavedVersion, version); if (version === draftVersion) localSaveFailed = false; }
    else { localSaveFailed = true; showStorageFailure(false); }
    updateSaveStatus();
  }
  return ok;
}
function changed() {
  if (!state.current || state.current.status !== 'open' || pendingDelivery) return;
  draftVersion++; submissionId = null; updateSaveStatus();
  if (!surface) persistWorking();
  else if (!localDraftTimer) localDraftTimer = setTimeout(persistWorking, 120);
  clearTimeout(saveTimer);
  if (!draftBlocked) saveTimer = setTimeout(saveDraftNow, 700);
}
function updateSaveStatus(override) {
  const info = $('#connection-info-status');
  if (info) info.textContent = t(connectionText);
  const el = $('#save-status'); if (!el) return;
  const unsynced = state.current?.status === 'open' && draftVersion !== savedVersion;
  let color = 'ready', text = override || 'Synced';
  if (localOnlyView || draftBlocked || pendingDelivery?.conflict || (unsynced && localSaveFailed)) {
    color = 'error';
    text = localSaveFailed && unsynced ? 'Unsaved. Keep this page open.' : localOnlyView ? 'Local copy. Unsent.' : 'Sync needs attention';
  } else if (!navigator.onLine) {
    color = 'error'; text = 'Disconnected';
  } else if (!state.connected || pendingDelivery || pendingSubmission || unsynced) {
    color = 'pending';
    text = pendingDelivery || pendingSubmission ? 'Waiting for confirmation' : !state.connected ? connectionText : 'Sync pending';
  }
  el.dataset.state = color;
  const label = $('#sync-label'), message = t(text);
  if (label && label.textContent !== message) label.textContent = message;
}
async function saveDraftNow(throwError = false) {
  clearTimeout(saveTimer);
  const session = state.current;
  if (!session || session.status !== 'open' || currentData === null || pendingDelivery) return;
  if (draftBlocked) { if (throwError) throw new ApiError('Resolve the other device’s changes before sending.', 409, 'DRAFT_CONFLICT'); return; }
  if (!pendingSave && draftVersion === savedVersion && !saving) return;
  if (!saving) {
    const id = session.id, revision = session.revision;
    saving = (async () => {
      // New edits stay in currentData. The immutable in-flight request survives
      // a lost acknowledgement and is replayed before any newer snapshot.
      while (state.current?.id === id && state.current.revision === revision && (pendingSave || draftVersion !== savedVersion)) {
        pendingSave ||= { localVersion: draftVersion, body: { revision, baseDraftVersion: state.current.draftVersion || 0, saveId: uid(), data: structuredClone(currentData) } };
        if (!await persistWorking()) { const error = new Error('Browser storage is unavailable. Download the unsent draft or restore storage.'); error.code = 'LOCAL_STORAGE'; throw error; }
        const request = pendingSave;
        const result = await api(`/api/sessions/${id}/draft`, { method: 'PUT', body: request.body });
        if (state.current?.id !== id || state.current.revision !== revision) return result;
        state.current.draftVersion = result.draftVersion;
        state.current.draft = { data: request.body.data, savedAt: result.savedAt };
        savedVersion = Math.max(savedVersion, request.localVersion);
        pendingSave = null;
        await persistWorking();
      }
      scheduleRefresh();
    })();
  }
  const request = saving;
  try { return await request; }
  catch (error) {
    if (error.status === 409) {
      draftBlocked = true;
      if (error.code === 'DRAFT_CONFLICT' || error.code === 'IDEMPOTENCY_CONFLICT') showDraftConflict(session.id);
      else showBanner(error.message, 'warning', () => openSession(session.id, { force: true, remote: true }));
    } else if (error.code === 'LOCAL_STORAGE') showStorageFailure(false);
    else if (error.status && error.status < 500) showBanner(error.message, 'warning');
    if (throwError) throw error;
  } finally { if (saving === request) saving = null; updateSaveStatus(); }
}

async function sendEvent(type, data, session = state.current) {
  if (!session || session.status !== 'open' || (state.current?.id === session.id && pendingDelivery)) return;
  return api(`/api/sessions/${session.id}/events`, { method: 'POST', body: { revision: session.revision, type, data, clientTime: Date.now(), eventId: uid() } });
}
async function sendNote(event) {
  event.preventDefault();
  const form = event.currentTarget, session = state.current;
  if (session?.status !== 'open' || pendingDelivery || noteSaving) return;
  const button = $('button[type="submit"]', form), input = $('#note-input'), error = $('#note-error');
  const text = input?.value.trim() || '', fields = session.ui?.panel?.fields || [];
  const inputs = new Map($$('[data-field]', form).map(item => [item.dataset.field, item]));
  const values = Object.create(null);
  for (const field of fields) {
    const element = inputs.get(field.id);
    const value = element && readField(field, element, true);
    if (value === undefined) { error.textContent = t('Enter a value for “{field}”.', { field: field.label }); element?.focus(); return; }
    values[field.id] = value;
  }
  if (!text && !fields.length) { setCopy(error, 'Enter a note.'); input?.focus(); return; }
  const payload = { text, revision: session.revision, ...(fields.length ? { values } : {}) };
  const signature = JSON.stringify(payload);
  if (noteRequest?.signature !== signature) noteRequest = { signature, clientTime: Date.now(), eventId: uid() };
  const request = noteRequest;
  error.textContent = ''; delete error.dataset.copy; button.disabled = true; noteSaving = true;
  setSubmissionLock();
  try {
    if (!await persistNoteDraft()) throw new Error('The note draft is not saved yet. Keep this page open.');
    await api(`/api/sessions/${session.id}/notes`, { method: 'POST', body: {
      ...payload, clientTime: request.clientTime, eventId: request.eventId,
    } });
    if (noteRequest === request) noteRequest = null;
    if (state.current === session) {
      if (input && input.value.trim() === text) { input.value = ''; noteText = ''; }
      noteFields = Object.create(null);
      if (surface && drawingNote(currentData)) {
        const { text: legacy, ...paper } = currentData;
        currentData = paper;
        changed();
      }
      for (const field of fields) {
        const element = inputs.get(field.id);
        if (field.type === 'text' && element.value === values[field.id]) element.value = field.value;
      }
      await persistNoteDraft();
      await syncNotes(session, true).catch(scheduleRefresh);
    }
  } catch (err) { setCopy(error, err.message || 'Could not send the note. Try again.'); }
  finally { noteSaving = false; button.disabled = false; setSubmissionLock(); }
}
async function syncNotes(session, scrollToEnd = false) {
  const detail = await api(`/api/sessions/${session.id}`);
  if (state.current !== session || detail.revision !== session.revision) return;
  if (applyNotes(session, detail) || scrollToEnd) renderNoteHistory(scrollToEnd);
}
function applyNotes(session, detail) {
  const version = detail.notesVersion || 0, previous = session.notesVersion || 0;
  if (version < previous || (version === previous && detail.notes.length === session.notes?.length)) return false;
  session.notes = detail.notes;
  session.notesVersion = version;
  return true;
}
function renderNoteHistory(scrollToEnd = true) {
  const history = $('#note-history'); if (!history) return;
  const session = state.current, notes = session?.notes || [];
  const fields = new Map((session?.ui?.panel?.fields || []).map(field => [field.id, field]));
  const focusedNote = document.activeElement?.closest('#note-history') === history ? document.activeElement.dataset.deleteNote : undefined;
  const scrollTop = history.scrollTop;
  history.innerHTML = notes.map(note => {
    const text = note.text ?? note.data?.text ?? '';
    const values = Object.entries(note.data?.values ?? {}).map(([id, value]) => {
      const field = fields.get(id);
      const display = field?.options?.find(option => option.value === value)?.label ?? (typeof value === 'boolean' ? t(value ? 'Yes' : 'No') : value);
      return `<dt>${esc(note.fieldLabels?.[id] || field?.label || id)}</dt><dd>${esc(display)}</dd>`;
    }).join('');
    const removable = state.role === 'admin' || (state.device && state.device.id === note.deviceId);
    if (!text && !values) return '';
    return `<div class="note-entry"><div class="note-entry-copy"><span>${relativeDate(note.serverTime || note.createdAt)}</span>${text ? `<p>${esc(text)}</p>` : ''}${values ? `<dl>${values}</dl>` : ''}</div>
      ${removable ? `<button class="icon-button note-remove" type="button" data-delete-note="${note.id}" ${copyAttr('aria-label', 'Delete note')} ${copyAttr('title', 'Delete note')}>${icon('trash')}</button>` : ''}</div>`;
  }).join('');
  for (const button of $$('[data-delete-note]', history)) button.onclick = async () => {
    if (pendingDelivery || state.current !== session) return;
    button.disabled = true;
    try {
      await api(`/api/sessions/${session.id}/notes/${button.dataset.deleteNote}`, { method: 'DELETE' });
      if (state.current === session) await syncNotes(session).catch(scheduleRefresh);
    } catch (error) { whenError(error); }
    finally { button.disabled = false; }
  };
  const count = $('#note-count');
  const attached = ['annotate', 'sketch'].includes(session?.kind) && !!drawingNote(session.result?.data);
  if (count) count.textContent = (history.childElementCount + Number(attached)) || '';
  history.scrollTop = scrollToEnd ? history.scrollHeight : scrollTop;
  if (focusedNote !== undefined) {
    const nextFocus = $$('[data-delete-note]', history).find(button => button.dataset.deleteNote === focusedNote)
      || $('#note-form :is(input,textarea,select)') || $('#close-note');
    nextFocus?.focus({ preventScroll: true });
  }
}
function showBanner(text, kind = 'info', action) {
  const banner = $('#session-banner'); if (!banner) return;
  const message = document.createElement('span'); message.className = 'notice-message'; message.setAttribute('role', 'status'); setCopy(message, text);
  const close = document.createElement('button'); close.type = 'button'; close.className = 'icon-button notice-close';
  close.innerHTML = icon('close'); close.dataset.copyAriaLabel = 'Close notice'; close.setAttribute('aria-label', t('Close notice'));
  close.onclick = () => { banner.hidden = true; };
  banner.hidden = false; banner.className = `session-banner ${kind}`; banner.replaceChildren(message, close);
  if (action) { const b = document.createElement('button'); b.className = 'text-button'; setCopy(b, 'Open latest'); b.onclick = action; banner.append(b); }
}
function showDraftConflict(id) {
  showBanner('Another device updated this task. You can download your local changes before opening the latest version.', 'warning', () => openSession(id, { force: true, remote: true }));
  const banner = $('#session-banner'); if (!banner) return;
  const button = document.createElement('button'); button.className = 'text-button'; setCopy(button, 'Download current work');
  button.onclick = downloadResult; banner.append(button);
}
function setSubmissionLock() {
  const sending = pendingSubmission || !!preparingSubmission;
  const locked = state.loading || sending || !!pendingDelivery;
  const contentLocked = locked || (state.current?.kind === 'custom' && state.current.status !== 'open');
  const rename = $('#rename-task');
  if (rename) rename.disabled = locked;
  const content = $('#session-content');
  if (content) { content.inert = contentLocked; content.classList.toggle('delivery-locked', contentLocked); content.setAttribute('aria-busy', String(sending)); }
  const toolsLocked = locked || $('#sidebar')?.classList.contains('open');
  for (const tools of $$('#writing-tools, #agent-toolbar, #workspace-footer')) tools.inert = toolsLocked;
  const noteForm = $('#note-form');
  if (noteForm) noteForm.inert = locked || noteSaving;
  if (surface) surface.readOnly = locked || state.current?.status !== 'open';
  const button = $('#submit-session');
  if (button) {
    button.disabled = state.loading || sending || noteSaving;
  }
  renderSessionOffer();
  updateZoomControls();
  updateSaveStatus();
}
function showPendingDelivery() {
  if (!pendingDelivery) return;
  if (pendingDelivery.conflict) {
    showBanner('The task changed on the computer. You can download this unsent copy before opening the latest version.', 'warning', () => openSession(state.current.id, { force: true, remote: true }));
    const button = document.createElement('button'); button.className = 'text-button'; setCopy(button, 'Download local copy'); button.onclick = downloadResult; $('#session-banner').append(button);
  } else {
    showBanner(pendingDelivery.volatile ? 'The send is unconfirmed and storage is unavailable. Keep the page open to retry when reconnected.' : 'The send is unconfirmed. Your work is saved and will be checked when reconnected.', 'warning');
  }
  setSubmissionLock();
}
async function finishDelivery(result) {
  const delivery = pendingDelivery;
  if (!delivery || result.id !== delivery.sessionId || result.result?.submissionId !== delivery.body.submissionId) throw new Error('The computer’s confirmation does not match the current send.');
  const key = `${delivery.sessionId}:${delivery.body.revision}`;
  await Promise.all([draftCache.remove(key), draftCache.remove(`${key}:note`)]);
  if (pendingDelivery !== delivery || state.current?.id !== delivery.sessionId) return { sessionId: result.id, status: result.status };
  pendingDelivery = null; pendingSave = null; submissionId = null;
  hideToast();
  upsertSession(result); state.current = result; savedVersion = draftVersion;
  if (customFrame) {
    currentData = customDraft = result.result.data;
    renderNotePanel(result, true);
    renderTaskHeader(result);
    renderWorkspaceToolbar(result);
    updateTaskNames(result);
    $('#session-banner').hidden = true;
    renderNoteHistory();
    customFrame.contentWindow?.postMessage({ bridge: 'touchbridge/1', channel: customChannel, kind: 'state', state: result.config.initialState ?? {}, draft: customDraft, session: { id: result.id, revision: result.revision, title: result.title, status: result.status } }, '*');
  } else { destroyView(); currentData = result.result.data; renderSession(); renderList(); }
  setSubmissionLock();
  return { sessionId: result.id, status: result.status };
}
async function sendPreparedSubmission() {
  const delivery = pendingDelivery; if (!delivery || delivery.conflict) return;
  if (pendingSubmission) throw new Error('Sending. Please wait.');
  pendingSubmission = true; state.loading = true; setSubmissionLock();
  try {
    const result = await api(`/api/sessions/${delivery.sessionId}/submit`, { method: 'POST', body: delivery.body });
    return await finishDelivery(result);
  } catch (error) {
    if (error.status && [400, 413, 415, 422].includes(error.status)) {
      // The server rejected this request before committing it. Editing can
      // resume; a future submit must get a new ID and a new immutable snapshot.
      pendingDelivery = null; submissionId = null;
      await persistWorking(); showBanner(error.message, 'warning');
    } else { showPendingDelivery(); }
    error.noticeShown = true;
    throw error;
  } finally { pendingSubmission = false; state.loading = false; setSubmissionLock(); }
}
async function reconcileSubmission(retry = false, knownDetail = null) {
  if (!pendingDelivery || pendingDelivery.conflict || pendingSubmission) return;
  if (reconciling) return reconciling;
  const delivery = pendingDelivery;
  reconciling = (async () => {
    const detail = knownDetail || await api(`/api/sessions/${delivery.sessionId}`);
    if (pendingDelivery !== delivery || state.current?.id !== delivery.sessionId) return;
    if (detail.status === 'completed' && detail.result?.submissionId === delivery.body.submissionId) return finishDelivery(detail);
    if (detail.status !== 'open' || detail.revision !== delivery.body.revision || (detail.draftVersion || 0) !== delivery.body.baseDraftVersion) {
      delivery.conflict = true; await persistWorking(); showPendingDelivery(); return { status: 'conflict' };
    }
    if (retry) return sendPreparedSubmission();
    showPendingDelivery(); return { status: 'pending' };
  })();
  try { return await reconciling; }
  catch (error) { showPendingDelivery(); error.noticeShown = true; throw error; }
  finally { reconciling = null; }
}
function downloadDraftJSON() {
  if (!state.current) return;
  const payload = { sessionId: state.current.id, revision: state.current.revision, kind: state.current.kind, config: state.current.config, data: surface ? drawingDataWithNote(surface.getData()) : currentData, notes: state.current.notes };
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a'); link.href = url; link.download = `${displayTitle(state.current.title).replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)}-draft.json`; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
function showStorageFailure(canSubmit = false) {
  showBanner(canSubmit ? 'The draft is on the computer. You can send it once and keep this page open until confirmation.' : 'Browser storage is unavailable. Keep this page open and download the draft before restoring storage.', 'warning');
  const banner = $('#session-banner'); if (!banner) return;
  const download = document.createElement('button'); download.className = 'text-button'; setCopy(download, 'Download draft'); download.onclick = downloadDraftJSON; banner.append(download);
  if (canSubmit) {
    const send = document.createElement('button'); send.className = 'text-button'; setCopy(send, 'Send once');
    send.onclick = () => submitData(surface?.getData() ?? currentData, { allowVolatile: true }).catch(whenError); banner.append(send);
  }
}
async function submitCurrent() {
  const session = state.current;
  if (state.loading || pendingSubmission || preparingSubmission || noteSaving || session?.status !== 'open') return;
  hideToast();
  try {
    if (pendingDelivery?.conflict) { showPendingDelivery(); return; }
    if (pendingDelivery) { await reconcileSubmission(true); return; }
    if (session.kind === 'choice' && !currentData?.selected?.length) throw new Error('Select an option first.');
    const data = session.kind === 'custom' ? await requestCustomSubmission() : currentData;
    if (state.current === session) await submitData(data);
  } catch (error) { whenError(error); }
  finally { setSubmissionLock(); }
}
async function submitData(data, { allowVolatile = false } = {}) {
  if (pendingDelivery) {
    if (JSON.stringify(data) !== JSON.stringify(pendingDelivery.body.data)) throw new Error('A send is awaiting confirmation. Wait before sending new content.');
    return reconcileSubmission(true);
  }
  const session = state.current; if (!session || session.status !== 'open') throw new Error('This task has ended.');
  if (pendingSubmission) throw new Error('Sending. Please wait.');
  const panel = session.ui?.panel, notePanelFields = panel?.fields ?? [];
  const textPending = panel !== false && (panel?.notes ?? !notePanelFields.length) && noteText.trim() && noteText.trim() !== drawingNote(currentData).trim();
  if (noteSaving || textPending || notePanelFields.some(field => noteFields[field.id]?.type === field.type)) {
    throw new Error('Add the note or clear it before sending.');
  }
  surface?.finishStroke(); if (surface) data = drawingDataWithNote(surface.getData());
  currentData = structuredClone(data);
  if (session.kind === 'custom') customDraft = currentData;
  // A custom app may submit directly without first emitting a draft change.
  // Give that snapshot its own edit version before claiming it is saved.
  if (savedVersion === draftVersion && JSON.stringify(session.draft?.data) !== JSON.stringify(currentData)) draftVersion++;
  pendingSubmission = true; state.loading = true; setSubmissionLock();
  try {
    await saveDraftNow(true);
    const body = { revision: session.revision, baseDraftVersion: session.draftVersion || 0, submissionId: uid(), data: structuredClone(currentData) };
    if (surface) body.preview = surface.exportPreview();
    pendingDelivery = { sessionId: session.id, body, createdAt: Date.now() };
    if (!await persistWorking()) {
      if (allowVolatile) { pendingDelivery.volatile = true; }
      else { pendingDelivery = null;
      const error = new Error('Browser storage is unavailable. Download your work or restore storage before retrying.'); error.code = 'LOCAL_STORAGE'; throw error; }
    }
  } catch (error) {
    if (error.code === 'LOCAL_STORAGE') showStorageFailure(savedVersion === draftVersion);
    else if (error.code === 'DRAFT_CONFLICT' || error.code === 'IDEMPOTENCY_CONFLICT') showDraftConflict(session.id);
    else showBanner(error.message, 'warning');
    error.noticeShown = true;
    throw error;
  } finally { pendingSubmission = false; state.loading = false; setSubmissionLock(); }
  return sendPreparedSubmission();
}

function downloadResult() {
  const session = state.current;
  if (!session) return;
  try {
  const outputName = localOnlyView ? session.title : outputNameOf(session);
  const safeName = displayTitle(outputName).replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
  if (surface) { const a = document.createElement('a'); a.href = surface.exportPreview(); a.download = `${safeName}.png`; a.click(); }
  else { const blob = new Blob([JSON.stringify({ sessionId: session.id, revision: session.revision, kind: session.kind, outputName, data: currentData, notes: session.notes }, null, 2)], { type: 'application/json' }); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = `${safeName}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10000); }
  } catch (error) { whenError(error); }
}

async function syncIncomingDraft(summary) {
  const current = state.current;
  if (!current || current.status !== 'open' || (summary.draftVersion || 0) === (current.draftVersion || 0) || saving || pendingSubmission || pendingDelivery) return;
  if (draftVersion !== savedVersion || surface?.dirty) { showDraftConflict(current.id); return; }
  const id = current.id, revision = current.revision;
  const detail = await api(`/api/sessions/${id}`);
  if (state.current?.id !== id || state.current.revision !== revision) return;
  if (detail.revision !== revision || detail.status !== current.status) { scheduleRefresh(); return; }
  // The request can finish after a user starts a new stroke. Recheck before
  // touching local content, rather than relying on the earlier summary.
  if (draftVersion !== savedVersion || surface?.dirty || saving || pendingSubmission || pendingDelivery) { if (!saving && !pendingSubmission) showDraftConflict(id); return; }
  if ((detail.draftVersion || 0) <= (state.current.draftVersion || 0)) return;
  const data = detail.draft?.data ?? null;
  if (surface && !surface.replaceData(data || {})) return;
  currentData = data; state.current.draft = detail.draft; state.current.draftVersion = detail.draftVersion || 0;
  if ((detail.stateVersion || 0) >= (state.current.stateVersion || 0)) {
    state.current.config = detail.config; state.current.stateVersion = detail.stateVersion || 0;
  }
  const notesChanged = applyNotes(state.current, detail); submissionId = null;
  if (surface) {
    currentData = drawingDataWithNote(surface.getData());
  }
  else if (current.kind === 'choice') renderChoices(state.current);
  else if (current.kind === 'controls') { for (const timer of controlTimers) clearTimeout(timer); controlTimers.clear(); renderControls(state.current); }
  else if (current.kind === 'custom') {
    customDraft = data;
    customFrame?.contentWindow?.postMessage({ bridge: 'touchbridge/1', channel: customChannel, kind: 'state', state: state.current.config.initialState ?? {}, draft: data, session: { id, revision, title: detail.title, status: detail.status } }, '*');
  }
  await draftCache.put(`${id}:${revision}`, { data: currentData, pending: false, baseDraftVersion: state.current.draftVersion, updatedAt: Date.now() });
  if (state.current?.id === id) { updateSaveStatus('Synced edits from another device'); if (notesChanged) renderNoteHistory(false); }
}

async function refreshState() {
  const hint = activationHint;
  const next = await api('/api/state');
  const previousActiveId = state.activeSessionId;
  state.sessions = next.sessions || []; state.activeSessionId = next.activeSessionId; state.role = next.role; state.device = next.device;
  if (activationHint === hint) activationHint = null;
  if (state.role === 'device' && (state.activeSessionId !== previousActiveId || hint?.sessionId === state.activeSessionId)) {
    offeredSessionId = state.activeSessionId;
  }
  renderList();
  renderSessionOffer();
  if (state.current) {
    const updated = state.sessions.find(s => s.id === state.current.id);
    if (pendingDelivery) {
      if (updated && (updated.status !== 'open' || updated.revision !== pendingDelivery.body.revision || (updated.draftVersion || 0) !== pendingDelivery.body.baseDraftVersion)) await reconcileSubmission(false).catch(() => {});
    } else if (updated && (updated.revision !== state.current.revision || updated.status !== state.current.status)) {
      if (updated.revision !== state.current.revision) showBanner('The task has changed. Your draft is saved and you can open the latest version.', 'warning', () => openSession(updated.id, { force: true, remote: true }));
      else if (!state.loading && !$('#submit-session')?.disabled) await openSession(updated.id, { force: true, focus: false });
    } else if (updated && state.current.notes) {
      if (updated.title !== state.current.title || updated.outputName !== state.current.outputName) updateTaskNames(updated);
      await syncWorkspaceUI(updated);
      if (state.current?.id !== updated.id) return;
      await syncIncomingDraft(updated);
      if (state.current?.id !== updated.id) return;
      if (state.current.kind === 'custom' && (updated.stateVersion || 0) > (state.current.stateVersion || 0)) {
        const session = state.current;
        const nextState = await api(`/api/sessions/${session.id}/state`);
        if (state.current === session && nextState.stateVersion > (session.stateVersion || 0)) {
          session.stateVersion = nextState.stateVersion; session.config.initialState = nextState.state;
          customFrame?.contentWindow?.postMessage({ bridge: 'touchbridge/1', channel: customChannel, kind: 'state', state: nextState.state, draft: customDraft, session: { id: session.id, revision: session.revision, title: session.title, status: session.status } }, '*');
        }
      }
      if ((updated.notesVersion || 0) > (state.current.notesVersion || 0) || (updated.noteCount || 0) !== state.current.notes.length) {
        await syncNotes(state.current);
      }
    }
  }
}

async function syncWorkspaceUI(summary) {
  const session = state.current;
  if ((summary.uiVersion || 0) <= (session.uiVersion || 0)) {
    session.instructions = summary.instructions;
    return;
  }
  if (surface?.dirty) return;
  const detail = await api(`/api/sessions/${session.id}`);
  if (state.current !== session || surface?.dirty || detail.revision !== session.revision || detail.status !== session.status ||
      (detail.uiVersion || 0) <= (session.uiVersion || 0)) return;
  const ui = detail.ui;
  const before = session.ui;
  session.ui = ui;
  session.instructions = detail.instructions;
  session.uiVersion = detail.uiVersion;
  const panelChanged = JSON.stringify(before?.panel) !== JSON.stringify(ui?.panel);
  if (panelChanged) renderNotePanel(session, true);
  else if (before?.download !== ui?.download) updateNoteDownload(session);
  if (before?.send !== ui?.send || before?.rename !== ui?.rename || (before?.panel === false) !== (ui?.panel === false) ||
      before?.panel?.title !== ui?.panel?.title) renderTaskHeader(session);
  if (JSON.stringify(before?.toolbar) !== JSON.stringify(ui?.toolbar)) renderWorkspaceToolbar(session);
  renderNoteHistory();
  setSubmissionLock();
}
function scheduleRefresh() { if (!refreshTimer) refreshTimer = setTimeout(() => { refreshTimer = null; refreshState().catch(whenError); }, 180); }
function schedulePairExpiry(info) {
  clearTimeout(pairExpiryTimer); const delay = Date.parse(info?.pairing?.expiresAt) - Date.now();
  if (info?.pairing?.required !== false && delay > 0 && state.role === 'admin') pairExpiryTimer = setTimeout(() => refreshAdminStatus().catch(() => {}), Math.min(delay + 150, 2147483647));
}
async function refreshAdminStatus() {
  if (state.role !== 'admin') return;
  state.admin = await api('/api/admin/status'); schedulePairExpiry(state.admin);
  if ($('#dialog').open && $('#pair-qr')) renderConnections(state.admin);
}
function scheduleAdminRefresh() { if (!adminRefreshTimer) adminRefreshTimer = setTimeout(() => { adminRefreshTimer = null; refreshAdminStatus().catch(() => {}); }, 200); }
async function connectEvents() {
  const generation = ++streamLoop; streamController?.abort(); let backoff = 800;
  while (token && generation === streamLoop) {
    streamController = new AbortController(); const controller = streamController; let heartbeatTimer;
    const armHeartbeat = () => { clearTimeout(heartbeatTimer); heartbeatTimer = setTimeout(() => controller.abort(), 45000); };
    try {
      armHeartbeat();
      setConnection(backoff > 800 ? 'Reconnecting' : 'Connecting', false);
      const response = await fetch('/api/events', { headers: { Accept: 'text/event-stream', Authorization: `Bearer ${token}`, ...(lastEventId ? { 'Last-Event-ID': lastEventId } : {}) }, credentials: 'same-origin', signal: controller.signal });
      if (response.status === 401 || response.status === 403) { await unauthenticate(); return; }
      if (!response.ok || !response.body) throw new Error('Event stream unavailable');
      setConnection('Connected', true); backoff = 800; await refreshState(); if (state.role === 'admin') scheduleAdminRefresh();
      if (pendingDelivery) reconcileSubmission(true).catch(() => {}); else saveDraftNow();
      const reader = response.body.getReader(), decoder = new TextDecoder(); let buffer = '';
      while (generation === streamLoop) {
        const { value, done } = await reader.read(); if (done) break; armHeartbeat();
        buffer += decoder.decode(value, { stream: true }); buffer = buffer.replace(/\r\n/g, '\n');
        let boundary;
        while ((boundary = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
          const lines = [];
          for (const line of block.split('\n')) { if (line.startsWith('id:')) lastEventId = line.slice(3).trim(); if (line.startsWith('data:')) lines.push(line.slice(5).replace(/^ /, '')); }
          const data = lines.join('\n');
          if (data) {
            scheduleRefresh();
            try {
              const change = JSON.parse(data);
              if (state.role === 'device' && change.type === 'session.activated') activationHint = change;
              if (state.role === 'admin' && /^(device\.|pairing\.)/.test(change.type)) scheduleAdminRefresh();
            } catch {}
          }
        }
        if (buffer.length > 1024 * 1024) throw new Error('Event content too large');
      }
    } catch (err) { if (generation !== streamLoop || !token) break; } finally { clearTimeout(heartbeatTimer); }
    if (generation !== streamLoop || !token) break;
    setConnection(navigator.onLine ? 'Reconnecting' : 'Waiting for network', false); updateSaveStatus();
    await new Promise(resolve => setTimeout(resolve, backoff)); backoff = Math.min(10000, backoff * 1.6);
  }
}
async function unauthenticate({ reconnect = false } = {}) {
  ++streamLoop; streamController?.abort(); clearTimeout(pairExpiryTimer); clearTimeout(adminRefreshTimer);
  state.loading = true; setSubmissionLock();
  const canLeave = await preserveBeforeLeaving();
  clearCredentials();
  state.loading = false;
  if (canLeave) {
    destroyView();
    if (reconnect) return initialize();
    renderDisconnected('The connection expired. Please reconnect.');
  }
  else {
    setConnection('Pairing required', false); setSubmissionLock();
    showStorageFailure(false);
    const reconnect = document.createElement('button'); reconnect.className = 'text-button'; setCopy(reconnect, 'Pair again'); reconnect.onclick = repairPairing;
    $('#session-banner')?.append(reconnect);
  }
}
async function repairPairing() {
  const heading = `<div class="dialog-heading"><h2>${copy('Pair again')}</h2></div><p class="muted-text repair-note">${copy('Your work will stay on this page.')}</p>`;
  dialog(`${heading}<p id="repair-status" role="status">${copy('Connecting…')}</p>`);
  async function resume() {
    state.role = 'device'; $('#dialog').close();
    draftBlocked = false; connectEvents(); await saveDraftNow();
  }
  try { await connectDevice(); await resume(); }
  catch (err) {
    if (!$('#dialog').open || !$('#repair-status')) return;
    if (err.code === 'PAIR_CODE_REQUIRED') dialog(heading + codeForm('repair-pair'), () => bindCodeForm('repair-pair', resume));
    else setCopy($('#repair-status'), err.message);
  }
}

async function initialize() {
  if (!token) {
    if (pairIntent === null) return connectHere();
    const code = pairIntent; pairIntent = null;
    renderPairCode(code); return;
  }
  try {
    const result = await api('/api/state'); Object.assign(state, result); state.current = null; state.view = 'idle'; pairIntent = null;
    offeredSessionId = activationHint = null;
    if (state.role === 'admin') { state.admin = await api('/api/admin/status'); schedulePairExpiry(state.admin); }
    renderShell(); renderIdle();
    const requested = entrySession; entrySession = null;
    const pending = pendingTasks();
    const target = requested ? pending.find(session => session.id === requested) : state.role === 'device' && pending.length === 1 ? pending[0] : null;
    const last = await draftCache.get('__lastSession');
    const lastSummary = state.sessions.find(session => session.id === last?.id);
    if (lastSummary) { rememberOpenedSession(lastSummary.id); renderList(); }
    const previous = lastSummary ? await draftCache.get(`${last.id}:${lastSummary.revision}`) : null;
    if (previous?.submission || previous?.request || previous?.pending) await openSession(last.id, { focus: false });
    if (target && target.id !== state.current?.id) await openSession(target.id, { focus: false });
    else if (!state.current && (requested || (state.role === 'device' && pending.length > 1))) {
      setSidebar(true, false);
      if (requested) toast('This session has ended.');
    }
    connectEvents();
  } catch (err) {
    if (err.status === 401 || err.status === 403) { await unauthenticate({ reconnect: true }); }
    else {
      $('#app').innerHTML = `<main class="reconnect-screen"><header class="reconnect-heading"><h1>${copy('Computer unavailable')}</h1>${languageControl()}</header>
        <p>${copy('Check that Side Input is running on the computer.')}</p><button class="button primary" id="retry-connect">${copy('Reconnect')}</button></main>`;
      $('#retry-connect').onclick = initialize;
    }
  }
}
window.addEventListener('online', () => { if (token && state.role) connectEvents(); else if (token) initialize(); });
window.addEventListener('hashchange', async () => {
  const requested = sessionFromHash(new URLSearchParams(location.hash.slice(1)));
  if (!requested) return;
  history.replaceState(null, '', location.pathname + location.search);
  if (!token || !state.role) { entrySession = requested; return; }
  try {
    await refreshState();
    if (pendingTasks().some(session => session.id === requested)) await openSession(requested);
    else { setSidebar(true); toast('This session has ended.'); }
  } catch (err) { whenError(err); }
});
window.addEventListener('offline', () => { setConnection('Waiting for network', false); updateSaveStatus(); });
window.addEventListener('storage', event => {
  if (event.key !== openedSessionsKey) return;
  for (const id of readOpenedSessions()) openedSessions.add(id);
  renderList();
});
window.addEventListener('blur', () => { surface?.interruptInput(); renderSessionOffer(); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && token && state.role) {
    if (!state.connected) connectEvents();
    refreshState().catch(() => {});
    playOfferSound();
  } else if (document.visibilityState === 'hidden') {
    persistNoteDraft(); surface?.interruptInput();
    if (state.current) persistWorking();
    if (!pendingDelivery) saveDraftNow();
  }
});
window.addEventListener('pagehide', () => {
  persistNoteDraft(); surface?.interruptInput();
  if (state.current && (pendingDelivery || pendingSave || draftVersion !== savedVersion)) persistWorking();
});
window.addEventListener('beforeunload', event => { if ((pendingDelivery && (localSaveFailed || pendingDelivery.volatile)) || (localSaveFailed && draftVersion !== savedVersion)) { event.preventDefault(); event.returnValue = ''; } });
document.addEventListener('pointerdown', event => {
  if (!event.target.closest?.('#writing-tools, #agent-toolbar, #workspace-footer, #drawing-stage')) closeToolPopovers();
  if (!event.target.closest?.('#language-control') && $('#language-menu')?.hidden === false) setLanguageMenu(false);
});
document.addEventListener('click', event => {
  const choice = event.target.closest?.('button[data-language]');
  if (choice && languageOptions.includes(choice.dataset.language)) {
    language = choice.dataset.language;
    setStorage(localStorage, languageKey, language);
    applyLanguage();
    if (choice.closest('#language-menu')) setLanguageMenu(false, true);
    return;
  }
  if (event.target.closest?.('#language-toggle')) setLanguageMenu($('#language-menu').hidden);
});
document.addEventListener('keydown', event => {
  if ($('#dialog').open) return;
  if (event.key === 'Escape') {
    if ($('#language-menu')?.hidden === false) { event.preventDefault(); setLanguageMenu(false, true); return; }
    if ($('#sidebar')?.classList.contains('open')) { event.preventDefault(); closeSidebar(); return; }
    if ($('#note-panel') && !$('#note-panel').hidden) { event.preventDefault(); setNotePanel(false); return; }
    if ($('.tool-panel:not([hidden])')) { event.preventDefault(); closeToolPopovers(true); return; }
    if ($('#session-offer')?.hidden === false) { event.preventDefault(); offeredSessionId = null; renderSessionOffer(); return; }
  }
  if (!surface || surface.penDown || pendingDelivery || pendingSubmission || state.current?.status !== 'open' || /INPUT|TEXTAREA|SELECT/.test(event.target.tagName) || event.target.isContentEditable) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && $(event.shiftKey ? '#redo' : '#undo')) {
    event.preventDefault(); event.shiftKey ? surface.redo() : surface.undo();
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y' && $('#redo')) { event.preventDefault(); surface.redo(); }
  if (event.key === 'Escape' && $('#fit-canvas')) surface.fit();
});
observeShellViewport((scale, changed) => {
  shellScale = scale;
  if (changed) surface?.resize();
  syncOverlayViewport();
});
applyLanguage();
initialize();
