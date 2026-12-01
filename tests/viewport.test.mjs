import test from 'node:test';
import assert from 'node:assert/strict';
import { observeShellViewport } from '../public/viewport.js';

test('a late restored zoom fits the shell, then clears when the viewport returns to normal', t => {
  const viewport = Object.assign(new EventTarget(), { width: 820, height: 1080, scale: 1, offsetLeft: 0, offsetTop: 0 });
  const window = Object.assign(new EventTarget(), { visualViewport: viewport });
  const styles = new Map(), attributes = new Set(), frames = [];
  const root = {
    clientWidth: 820,
    style: { setProperty: (name, value) => styles.set(name, value), removeProperty: name => styles.delete(name) },
    toggleAttribute(name, enabled) { if (enabled) attributes.add(name); else attributes.delete(name); },
  };
  const document = Object.assign(new EventTarget(), { documentElement: root, hidden: false });
  const globals = { window, document, requestAnimationFrame: callback => frames.push(callback) };
  for (const [name, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name]; });
  }
  const updates = [];
  observeShellViewport((scale, changed) => updates.push({ scale, changed }));
  assert.deepEqual(updates, [{ scale: 1, changed: false }]);

  Object.assign(viewport, { width: 410, height: 540, scale: 2, offsetLeft: 80, offsetTop: 45 });
  window.dispatchEvent(new Event('pageshow'));
  viewport.dispatchEvent(new Event('resize'));
  assert.equal(frames.length, 1);
  frames.shift()();
  assert.deepEqual(updates.at(-1), { scale: .5, changed: true });
  assert.ok(attributes.has('data-fit-viewport'));
  assert.equal(styles.get('--shell-width'), '820px');
  assert.equal(styles.get('--shell-height'), '1080px');
  assert.equal(styles.get('--shell-left'), '80px');
  assert.equal(styles.get('--shell-top'), '45px');

  Object.assign(viewport, { width: 820, height: 470, scale: 1, offsetLeft: 0, offsetTop: 0 });
  viewport.dispatchEvent(new Event('resize'));
  frames.shift()();
  assert.deepEqual(updates.at(-1), { scale: 1, changed: true });
  assert.equal(attributes.size, 0);
  assert.equal(styles.size, 0);
});
