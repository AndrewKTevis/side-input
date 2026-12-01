import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../public/bridge-sdk.js', import.meta.url), 'utf8');
const CHANNEL = 'a-unique-test-channel-with-no-credential';
const tick = () => new Promise(resolve => setImmediate(resolve));
const clean = value => JSON.parse(JSON.stringify(value));

function harness(t) {
  const listeners = new Map();
  const messages = [];
  const parent = { postMessage(message) { messages.push(clean(message)); } };
  const window = {
    parent,
    __TOUCHBRIDGE_CHANNEL__: CHANNEL,
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(handler);
    },
    removeEventListener(type, handler) { listeners.get(type)?.delete(handler); }
  };
  const context = vm.createContext({ window, TextEncoder, console, setTimeout, clearTimeout, setInterval, clearInterval });
  vm.runInContext(source, context);
  const dispatch = (type, event) => [...listeners.get(type) || []].forEach(handler => handler(event));
  const send = (message, source = parent) => dispatch('message', { source, data: { bridge: 'touchbridge/1', channel: CHANNEL, ...message } });
  const dispose = () => dispatch('pagehide', {});
  t.after(dispose);
  return { api: window.SideInput, window, messages, send, dispose };
}

test('custom app cannot initialize from another frame or an old channel', async t => {
  const h = harness(t);
  let initialized = false;
  h.api.ready.then(() => { initialized = true; });
  h.send({ kind: 'init', state: { compromised: true } }, {});
  h.send({ kind: 'init', channel: 'wrong', state: { compromised: true } });
  h.send({ kind: 'state', state: { premature: true } });
  await tick();
  assert.equal(initialized, false);
  assert.equal(h.messages[0].kind, 'ready');
  h.send({ kind: 'init', state: { value: 42 }, draft: { positions: [] }, session: { id: 's1', revision: 1 } });
  assert.equal(await h.api.ready, h.api);
  assert.equal(h.window.TouchBridge, h.api);
  assert.deepEqual(clean(h.api.state), { value: 42 });
  assert.deepEqual(clean(h.api.draft), { positions: [] });
  assert.equal(h.api.session.id, 's1');
  assert.equal(h.window.__TOUCHBRIDGE_CHANNEL__, undefined);
});

test('submit and draft await matching host acknowledgements and propagate errors', async t => {
  const h = harness(t);
  h.send({ kind: 'init', state: {}, draft: null, session: { id: 's1', revision: 1 } });
  await h.api.ready;
  const saved = h.api.saveDraft({ strokes: [{ x: 4, y: 7 }] });
  await tick();
  const request = h.messages.at(-1);
  assert.equal(request.method, 'saveDraft');
  assert.deepEqual(request.data, { strokes: [{ x: 4, y: 7 }] });
  let settled = false;
  saved.then(() => { settled = true; });
  h.send({ kind: 'response', channel: 'wrong', id: request.id, ok: true });
  h.send({ kind: 'response', id: request.id, ok: true }, {});
  await tick();
  assert.equal(settled, false);
  h.send({ kind: 'response', id: request.id, ok: true, value: { savedAt: 'now' } });
  assert.equal((await saved).savedAt, 'now');
  assert.deepEqual(clean(h.api.draft), request.data);
  const submitted = h.api.submit({ confirmed: true });
  const rejection = assert.rejects(submitted, e => e.code === 'REVISION_MISMATCH');
  await tick();
  h.send({ kind: 'response', id: h.messages.at(-1).id, ok: false, error: { code: 'REVISION_MISMATCH', message: 'Source changed.' } });
  await rejection;
});

test('data limits and serializability are enforced before crossing the frame boundary', async t => {
  const h = harness(t);
  h.send({ kind: 'init', state: {}, draft: null, session: {} });
  await h.api.ready;
  await assert.rejects(h.api.emit('bad event', {}), e => e.code === 'INVALID_TYPE');
  await assert.rejects(h.api.submit({ point: Infinity }), e => e.code === 'INVALID_DATA');
  await assert.rejects(h.api.submit({ callback() {} }), e => e.code === 'INVALID_DATA');
  const cycle = {}; cycle.self = cycle;
  await assert.rejects(h.api.submit(cycle), e => e.code === 'INVALID_DATA');
  await assert.rejects(h.api.submit({ text: 'x'.repeat(1024 * 1024) }), e => e.code === 'DATA_TOO_LARGE');
  assert.equal(h.messages.filter(m => m.kind === 'request').length, 0);
});

test('configured toolbar actions arrive only from the current host channel to the active frame', async t => {
  const h = harness(t), actions = [];
  const unsubscribe = h.api.onAction(action => actions.push(action.id));
  h.send({ kind: 'action', action: { id: 'before-ready' } });
  h.send({ kind: 'init', state: {}, draft: null, session: { id: 's1', revision: 1, status: 'open' } });
  await h.api.ready;
  h.send({ kind: 'action', action: { id: 'other-frame' } }, {});
  h.send({ kind: 'action', channel: 'wrong', action: { id: 'old-channel' } });
  h.send({ kind: 'action', action: { id: 'preview' } });
  unsubscribe();
  h.send({ kind: 'action', action: { id: 'after-unsubscribe' } });
  assert.deepEqual(actions, ['preview']);
});

test('the host send button can request live data or receive a required-selection message', async t => {
  const h = harness(t);
  h.send({ kind: 'init', state: {}, draft: null, session: { id: 's1', revision: 1, status: 'open' } });
  await h.api.ready;
  h.send({ kind: 'prepare-submit', id: 'ask-default' });
  assert.equal(h.messages.at(-1).useDraft, true);
  let choice;
  const unsubscribe = h.api.onSubmit(() => {
    if (!choice) throw new Error('Choose a sound first.');
    return { tone: choice };
  });
  h.send({ kind: 'prepare-submit', id: 'wrong-window' }, {});
  h.send({ kind: 'prepare-submit', channel: 'wrong', id: 'wrong-channel' });
  h.send({ kind: 'prepare-submit', id: 'empty' });
  await tick();
  assert.equal(h.messages.at(-1).error, 'Choose a sound first.');
  choice = 'rising';
  h.send({ kind: 'prepare-submit', id: 'with-choice' });
  await tick();
  assert.deepEqual(h.messages.filter(m => m.kind === 'prepared-submit').map(m => m.id), ['ask-default', 'empty', 'with-choice']);
  assert.deepEqual(h.messages.at(-1).data, { tone: 'rising' });
  unsubscribe();
  h.send({ kind: 'prepare-submit', id: 'fallback-after-unsubscribe' });
  assert.equal(h.messages.at(-1).useDraft, true);
});

test('state listeners unsubscribe and destroying a frame rejects outstanding work', async t => {
  const h = harness(t);
  const observed = [];
  const stop = h.api.onState(state => observed.push(state.value));
  h.send({ kind: 'init', state: { value: 1 }, draft: null, session: {} });
  await h.api.ready;
  h.send({ kind: 'state', state: { value: 2 } });
  stop();
  h.send({ kind: 'state', state: { value: 3 } });
  assert.deepEqual(observed, [1, 2]);
  const request = h.api.emit('drag.finish', { x: .5 });
  const rejected = assert.rejects(request, e => e.code === 'APP_CLOSED');
  await tick();
  h.dispose();
  await rejected;
  await assert.rejects(h.api.submit({}), e => e.code === 'APP_CLOSED');
});
