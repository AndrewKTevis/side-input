// These tests exercise the real input/coordinate implementation. The canvas
// context is a no-op: they intentionally do not claim visual/browser rendering QA.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DrawingSurface } from '../public/canvas.js';
import { drawingColors } from '../public/palette.js';

function context2d() {
  const methods = ['save', 'restore', 'setTransform', 'clearRect', 'beginPath', 'rect', 'clip', 'fillRect',
    'drawImage', 'strokeRect', 'moveTo', 'lineTo', 'quadraticCurveTo', 'bezierCurveTo', 'closePath', 'stroke', 'arc', 'fill', 'scale'];
  return Object.fromEntries(methods.map(name => [name, () => {}]));
}

function surface(t, { config = {}, data = {}, readOnly = false, copyChangeData = true } = {}) {
  const saved = new Map();
  const frames = new Map();
  let frameId = 0, clock = 1000;
  let shellScale = 1;
  const rect = { left: 38, top: 57, width: 900, height: 640 };
  class Element {
    constructor() { this.children = []; this.style = {}; this.events = new Map(); this.context = context2d(); }
    append(...children) { for (const child of children) { child.parent = this; this.children.push(child); } }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); }
    setAttribute() {}
    get clientWidth() { return rect.width; }
    get clientHeight() { return rect.height; }
    getBoundingClientRect() { return { ...rect, width: rect.width * shellScale, height: rect.height * shellScale }; }
    getContext() { return this.context; }
    addEventListener(type, listener) { this.events.set(type, listener); }
    removeEventListener(type) { this.events.delete(type); }
    setPointerCapture() {}
  }
  function global(name, value) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  global('document', { createElement: () => new Element() });
  global('window', { devicePixelRatio: 3 });
  global('ResizeObserver', class { observe() {} disconnect() {} });
  global('requestAnimationFrame', callback => { const id = ++frameId; frames.set(id, callback); return id; });
  global('cancelAnimationFrame', id => frames.delete(id));
  const changes = [];
  const element = new Element();
  const drawing = new DrawingSurface(element, { width: 1000, height: 600, ...config }, data, { readOnly, copyChangeData, onChange: change => changes.push(change) });
  t.after(() => {
    try { drawing.destroy(); }
    finally { for (const [name, descriptor] of saved) descriptor ? Object.defineProperty(globalThis, name, descriptor) : delete globalThis[name]; }
  });
  function event({ x = 200, y = 200, ...properties } = {}) {
    const origin = drawing.origin;
    return {
      pointerId: 1, pointerType: 'pen', button: 0, pressure: .5, tiltX: 0, tiltY: 0,
      timeStamp: clock += 5, clientX: rect.left + (origin.x + x * drawing.scale) * shellScale,
      clientY: rect.top + (origin.y + y * drawing.scale) * shellScale, preventDefault() {}, ...properties,
    };
  }
  function send(type, properties) {
    const e = event({ type, ...properties });
    drawing.overlay.events.get(type)(e);
    for (const [id, callback] of [...frames]) { frames.delete(id); callback(); }
    return e;
  }
  function stylusTouch(type, { x, y, force, identifier = 41 }, fingers = []) {
    const sample = event({ x, y });
    const touch = { identifier, target: drawing.overlay, touchType: 'stylus', clientX: sample.clientX, clientY: sample.clientY, force };
    const touches = type === 'touchstart' || type === 'touchmove' ? [...fingers, touch] : fingers;
    return send(type, { touches, changedTouches: [touch], cancelable: true });
  }
  return { drawing, rect, changes, event, send, advance: milliseconds => { clock += milliseconds; },
    stylusTouch,
    setShellScale(scale) { shellScale = scale; drawing.resize(); } };
}

const near = (a, b, message) => assert.ok(Math.abs(a - b) <= .011, `${message}: ${a} vs ${b}`);

test('existing example palettes get the new swatches while a custom palette is retained', () => {
  const standard = ['#ef655b', '#4f68e8', '#243246'];
  const writing = ['#22282d', '#294f9b', '#ae372b', '#276748'];
  assert.deepEqual(drawingColors(standard), [...standard, '#f0bd36', '#2b824e', '#ffffff']);
  assert.deepEqual(drawingColors(writing), [...writing, '#f0bd36', '#ffffff']);
  const custom = ['#344a32', '#733320'];
  assert.equal(drawingColors(custom), custom);
});

test('stored coordinates remain logical pixels through fitting, zooming, panning and resize', t => {
  const h = surface(t), d = h.drawing;
  assert.equal(d.dpr, 2);
  h.send('pointerdown', { x: 150, y: 220 });
  h.send('pointerup', { x: 150, y: 220 });
  const anchor = h.event({ x: 150, y: 220 });
  d.zoomAt(2.6, d.local(anchor));
  near(d.point(anchor).x, 150, 'Zoom keeps anchor x');
  near(d.point(anchor).y, 220, 'Zoom keeps anchor y');
  d.wheel(h.event({ deltaX: -72, deltaY: 41, ctrlKey: false, metaKey: false }));
  h.setShellScale(.55);
  h.send('pointerdown', { x: 150, y: 220 });
  h.send('pointerup', { x: 150, y: 220 });
  h.rect.width = 768; h.rect.height = 900; d.resize();
  h.send('pointerdown', { x: 150, y: 220 });
  h.send('pointerup', { x: 150, y: 220 });
  assert.equal(d.getData().strokes.length, 3);
  for (const stroke of d.getData().strokes) {
    near(stroke.points[0].x, 150, 'Stored x'); near(stroke.points[0].y, 220, 'Stored y');
  }
  d.fit();
  assert.equal(d.zoom, 1); assert.equal(d.panX, 0); assert.equal(d.panY, 0);
  assert.equal(d.getData().width, 1000); assert.equal(d.getData().height, 600);
});

test('pen samples retain pressure and tilt, include the release endpoint, and round-trip undo/redo', t => {
  const h = surface(t), d = h.drawing;
  h.send('pointerdown', { x: 100, y: 100, pressure: .21, tiltX: 12, tiltY: -9 });
  const coalesced = [h.event({ x: 180, y: 140, pressure: .6, tiltX: 20, tiltY: -6 }), h.event({ x: 240, y: 190, pressure: .83, tiltX: 28, tiltY: 5 })];
  h.send('pointermove', { x: 240, y: 190, pressure: .83, getCoalescedEvents: () => coalesced });
  h.send('pointerup', { x: 300, y: 260, pressure: 0 });
  const expected = d.getData();
  const stroke = expected.strokes[0];
  assert.equal(stroke.pressure, true);
  assert.equal(stroke.points[0].p, .21);
  assert.equal(stroke.points[0].tiltX, 12); assert.equal(stroke.points[0].tiltY, -9);
  assert.ok(stroke.points.some(p => p.p === .6 && p.tiltX === 20));
  assert.ok(stroke.points.some(p => p.p === .83 && p.tiltY === 5));
  near(stroke.points.at(-1).x, 300, 'Release endpoint x'); near(stroke.points.at(-1).y, 260, 'Release endpoint y');
  assert.ok(stroke.points.at(-1).p > 0);
  assert.equal(d.dirty, false);
  d.undo(); assert.equal(d.getData().strokes.length, 0);
  d.redo(); assert.deepEqual(d.getData(), expected);
  assert.equal(h.changes.length, 3);
});

test('resting a hand before, during, and after pen contact leaves the writing viewport fixed', t => {
  const h = surface(t), d = h.drawing;
  h.send('pointerdown', { pointerType: 'touch', pointerId: 10, x: 250, y: 300 });
  h.send('pointermove', { pointerType: 'touch', pointerId: 10, x: 310, y: 350 });
  h.send('pointerdown', { pointerType: 'touch', pointerId: 11, x: 400, y: 300 });
  h.send('pointermove', { pointerType: 'touch', pointerId: 11, x: 560, y: 350 });
  h.send('pointerdown', { x: 100, y: 100 });
  h.send('pointermove', { pointerType: 'touch', pointerId: 10, x: 360, y: 390 });
  h.send('wheel', { deltaX: 30, deltaY: -60 });
  h.send('pointermove', { x: 180, y: 130 });
  h.send('pointerup', { x: 230, y: 150 });
  h.send('pointermove', { pointerType: 'touch', pointerId: 11, x: 610, y: 390 });
  h.send('pointerup', { pointerType: 'touch', pointerId: 10 });
  h.send('pointerup', { pointerType: 'touch', pointerId: 11 });
  assert.equal(d.zoom, 1); assert.equal(d.panX, 0); assert.equal(d.panY, 0);
  assert.equal(d.getData().strokes.length, 1);
  near(d.getData().strokes[0].points[0].x, 100, 'Pen starts on the stationary page');
  near(d.getData().strokes[0].points.at(-1).x, 230, 'Pen ends on the stationary page');
});

test('a stylus touch can start and finish a stroke while a resting finger is held', t => {
  const h = surface(t), d = h.drawing;
  d.setFingerDraw(true);
  const restingFinger = [{ identifier: 10, touchType: 'direct' }];
  h.send('pointerdown', { pointerType: 'touch', pointerId: 10, x: 120, y: 120 });
  h.advance(650);
  h.stylusTouch('touchstart', { x: 560, y: 180, force: .22 }, restingFinger);
  h.send('pointerdown', { pointerType: 'pen', pointerId: 33, x: 560, y: 180, pressure: .22 });
  h.stylusTouch('touchmove', { x: 610, y: 210, force: .64 }, restingFinger);
  h.send('pointermove', { pointerType: 'touch', pointerId: 10, x: 168, y: 128 });
  h.stylusTouch('touchend', { x: 665, y: 235, force: 0 }, restingFinger);
  h.send('pointerup', { pointerType: 'pen', pointerId: 33, x: 665, y: 235, pressure: 0 });
  h.send('pointerup', { pointerType: 'touch', pointerId: 10 });
  assert.deepEqual(d.getData().strokes.map(stroke => [stroke.tool, ...stroke.points.map(p => [p.x, p.y, p.p])]),
    [['pen', [560, 180, .22], [610, 210, .64], [665, 235, .64]]]);
  assert.equal(d.penDown, false);
  assert.deepEqual([d.panX, d.panY, d.zoom], [0, 0, 1]);
});

test('stylus touch continues one native pen stroke after pointer cancellation', t => {
  const h = surface(t), d = h.drawing;
  h.send('pointerdown', { x: 100, y: 130, pressure: .3 });
  h.stylusTouch('touchstart', { x: 100, y: 130, force: .3 });
  h.send('pointermove', { x: 125, y: 147, pressure: .45 });
  h.stylusTouch('touchmove', { x: 125, y: 147, force: .45 });
  h.send('pointercancel', { x: 0, y: 0 });
  h.send('lostpointercapture', { x: 0, y: 0 });
  h.stylusTouch('touchmove', { x: 170, y: 130, force: .7 });
  h.stylusTouch('touchend', { x: 212, y: 139, force: 0 });
  assert.deepEqual(d.getData().strokes.map(stroke => stroke.points.map(p => p.x)), [[100, 125, 170, 212]]);
  assert.equal(d.penDown, false);
});

test('the move tool pans with one finger and pinches with two', t => {
  const h = surface(t), d = h.drawing;
  d.setTool('pan');
  h.send('pointerdown', { pointerType: 'touch', pointerId: 10, clientX: 280, clientY: 280 });
  h.send('pointermove', { pointerType: 'touch', pointerId: 10, clientX: 330, clientY: 310 });
  h.send('pointerup', { pointerType: 'touch', pointerId: 10, clientX: 330, clientY: 310 });
  assert.equal(d.getData().strokes.length, 0);
  assert.equal(d.panX, 50); assert.equal(d.panY, 30);
  h.send('pointerdown', { pointerType: 'touch', pointerId: 11, clientX: 300, clientY: 300 });
  h.send('pointerdown', { pointerType: 'touch', pointerId: 12, clientX: 500, clientY: 300 });
  h.send('pointermove', { pointerType: 'touch', pointerId: 12, clientX: 600, clientY: 300 });
  h.send('pointerup', { pointerType: 'touch', pointerId: 11, clientX: 300, clientY: 300 });
  h.send('pointerup', { pointerType: 'touch', pointerId: 12, clientX: 600, clientY: 300 });
  assert.equal(d.zoom, 1.5);
  assert.equal(d.getData().strokes.length, 0);
});

test('pinching moves a whole-paper preview and repaints the vectors when the gesture ends', t => {
  const h = surface(t), d = h.drawing;
  const preview = d.navigationPreview;
  let baseClears = 0, previewClears = 0;
  d.base.getContext('2d').clearRect = () => { baseClears++; };
  preview.getContext('2d').clearRect = () => { previewClears++; };
  const touch = (type, id, clientX) => h.send(type, { pointerType: 'touch', pointerId: id, clientX, clientY: 300 });
  touch('pointerdown', 10, 280);
  touch('pointerdown', 11, 500);
  touch('pointermove', 11, 560);
  const transform = preview.style.transform;
  touch('pointermove', 11, 610);
  assert.notEqual(preview.style.transform, transform);
  assert.equal(preview.hidden, false);
  assert.equal(baseClears, 0);
  assert.equal(previewClears, 1);
  touch('pointerup', 11, 610);
  touch('pointerup', 10, 280);
  assert.equal(preview.hidden, true);
  assert.equal(baseClears, 1);
  assert.equal(d.getData().strokes.length, 0);
});

test('colored tools remember independent widths and colors and only the pen uses pressure', t => {
  const h = surface(t), d = h.drawing;
  for (const [tool, color, width] of [['pen', '#a43c30', 7.5], ['marker', '#cf9400', 28], ['arrow', '#25479a', 9]]) {
    d.setTool(tool);
    d.setColor(color);
    d.setWidth(width);
    h.send('pointerdown', { x: 90, y: 110, pressure: .2 });
    h.send('pointermove', { x: 200, y: 150, pressure: .85 });
    h.send('pointerup', { x: 250, y: 180, pressure: .55 });
  }
  const strokes = d.getData().strokes;
  assert.deepEqual(strokes.map(({ tool, color, width, pressure }) => [tool, color, width, pressure]), [
    ['pen', '#a43c30', 7.5, true], ['marker', '#cf9400', 28, false], ['arrow', '#25479a', 9, false],
  ]);
  assert.equal(strokes[0].points[0].p, .2);
  assert.equal(strokes[0].points[1].p, .85);
  assert.ok(strokes.slice(1).every(stroke => stroke.points.every(point => point.p === .5)));
  d.setTool('pen');
  assert.equal(d.color, '#a43c30');
  assert.equal(d.lineWidth, 7.5);
});

test('fixed width defaults off and changing it affects only new pen strokes', t => {
  const h = surface(t), d = h.drawing;
  assert.equal(d.fixedPenWidth, false);
  d.setWidth(5);
  h.send('pointerdown', { x: 100, y: 120, pressure: .2 });
  d.setFixedPenWidth(true);
  h.send('pointermove', { x: 160, y: 145, pressure: .82 });
  h.send('pointerup', { x: 190, y: 160, pressure: 0 });
  d.setTool('arrow');
  d.setTool('pen');
  h.send('pointerdown', { x: 210, y: 170, pressure: .22 });
  h.send('pointermove', { x: 265, y: 220, pressure: .92 });
  h.send('pointerup', { x: 290, y: 230, pressure: 0 });
  d.setFixedPenWidth(false);
  h.send('pointerdown', { x: 310, y: 240, pressure: .23 });
  h.send('pointerup', { x: 360, y: 280, pressure: .61 });
  assert.deepEqual(d.getData().strokes.map(({ width, pressure, points }) => [width, pressure, points.map(p => p.p)]),
    [[5, true, [.2, .82, .82]], [5, false, [.5, .5, .5]], [5, true, [.23, .61]]]);
});

test('a second finger cancels provisional ink and navigates without changing the drawing', t => {
  const h = surface(t), d = h.drawing;
  d.setFingerDraw(true);
  h.send('pointerdown', { pointerType: 'touch', pointerId: 11, x: 100, y: 100 });
  h.send('pointermove', { pointerType: 'touch', pointerId: 11, x: 180, y: 130 });
  h.send('pointerup', { pointerType: 'touch', pointerId: 11, x: 210, y: 140 });
  assert.equal(d.getData().strokes.length, 1);
  const committed = d.getData();
  h.send('pointerdown', { pointerType: 'touch', pointerId: 12, x: 200, y: 200 });
  h.send('pointermove', { pointerType: 'touch', pointerId: 12, x: 220, y: 220 });
  assert.equal(d.dirty, true);
  h.send('pointerdown', { pointerType: 'touch', pointerId: 13, x: 500, y: 220 });
  h.send('pointermove', { pointerType: 'touch', pointerId: 13, x: 650, y: 220 });
  assert.ok(d.zoom > 1);
  const view = { zoom: d.zoom, x: d.panX, y: d.panY };
  h.send('pointerup', { pointerType: 'touch', pointerId: 12 });
  h.send('pointermove', { pointerType: 'touch', pointerId: 13, x: 710, y: 290 });
  h.send('pointerup', { pointerType: 'touch', pointerId: 13 });
  assert.deepEqual(d.getData(), committed);
  assert.deepEqual({ zoom: d.zoom, x: d.panX, y: d.panY }, view);
  assert.equal(d.dirty, false);
});

test('the pen tool can pinch and drag to reach both paper edges without adding strokes', t => {
  const h = surface(t, { config: { width: 1080, height: 1480 } }), d = h.drawing;
  const finger = (type, id, x, y) => h.send(type, { pointerType: 'touch', pointerId: id, clientX: x, clientY: y });
  finger('pointerdown', 10, 400, 250);
  finger('pointermove', 10, 420, 280);
  assert.equal(d.panY, 0, 'One resting finger does not move the paper');
  finger('pointerup', 10, 420, 280);
  finger('pointerdown', 10, 420, 280);
  finger('pointerdown', 11, 560, 280);
  finger('pointermove', 11, 730, 280);
  assert.ok(d.scale * d.height > d.viewHeight);
  finger('pointerup', 10, 420, 280);
  finger('pointerup', 11, 730, 280);
  h.send('wheel', { deltaX: 0, deltaY: -10000 });
  assert.ok(d.origin.y >= 0, 'Top of paper is reachable');
  h.send('pointerdown', { x: 500, y: 8 });
  h.send('pointerup', { x: 500, y: 8 });
  h.send('wheel', { deltaX: 0, deltaY: 10000 });
  assert.ok(d.origin.y + d.height * d.scale <= d.viewHeight, 'Bottom of paper is reachable');
  h.send('pointerdown', { x: 500, y: d.height - 8 });
  h.send('pointerup', { x: 500, y: d.height - 8 });
  assert.deepEqual(d.getData().strokes.map(s => s.points[0].y), [8, 1472]);
});

test('touch contacts during pen input cannot pan, pinch or add strokes', t => {
  const h = surface(t), d = h.drawing;
  d.setFingerDraw(true);
  h.send('pointerdown', { pointerType: 'pen', pointerId: 1, x: 100, y: 100 });
  h.send('pointerdown', { pointerType: 'touch', pointerId: 20, x: 400, y: 300 });
  h.send('pointermove', { pointerType: 'touch', pointerId: 20, x: 500, y: 400 });
  h.send('pointerdown', { pointerType: 'touch', pointerId: 21, x: 700, y: 400 });
  h.send('pointermove', { pointerType: 'pen', pointerId: 1, x: 180, y: 120 });
  h.send('pointerup', { pointerType: 'touch', pointerId: 20 });
  h.send('pointerup', { pointerType: 'touch', pointerId: 21 });
  h.send('pointerup', { pointerType: 'pen', pointerId: 1, x: 200, y: 140 });
  assert.equal(d.getData().strokes.length, 1);
  assert.equal(d.zoom, 1); assert.equal(d.panX, 0); assert.equal(d.panY, 0);
  assert.equal(d.penDown, false); assert.equal(d.pointers.size, 0);
  near(d.getData().strokes[0].points.at(-1).x, 200, 'Pen endpoint');
  h.send('pointerdown', { pointerType: 'touch', pointerId: 22, x: 400, y: 260 });
  h.send('pointermove', { pointerType: 'touch', pointerId: 22, x: 460, y: 290 });
  h.send('pointerup', { pointerType: 'touch', pointerId: 22, x: 520, y: 300 });
  assert.equal(d.getData().strokes.length, 1, 'Touch immediately after lifting the pen is ignored');
  h.advance(300);
  h.send('pointerdown', { pointerType: 'touch', pointerId: 23, x: 400, y: 260 });
  h.send('pointerup', { pointerType: 'touch', pointerId: 23, x: 460, y: 290 });
  assert.equal(d.getData().strokes.length, 2, 'Deliberate finger drawing remains available');
});

test('a second contact cancels a provisional finger erasure and restores the original strokes', t => {
  const h = surface(t), d = h.drawing;
  h.send('pointerdown', { x: 200, y: 200 });
  h.send('pointermove', { x: 400, y: 200 });
  h.send('pointerup', { x: 500, y: 200 });
  const original = d.getData();
  h.advance(300);
  d.setTool('eraser'); d.setFingerDraw(true);
  h.send('pointerdown', { pointerType: 'touch', pointerId: 10, x: 300, y: 200 });
  assert.equal(d.getData().strokes.length, 0);
  h.send('pointerdown', { pointerType: 'touch', pointerId: 11, x: 650, y: 300 });
  h.send('pointermove', { pointerType: 'touch', pointerId: 11, x: 700, y: 350 });
  h.send('pointerup', { pointerType: 'touch', pointerId: 10 });
  h.send('pointerup', { pointerType: 'touch', pointerId: 11 });
  assert.deepEqual(d.getData(), original);
  assert.equal(d.erasures.length, 0);
  // An intentional pen erasure remains undoable.
  d.fit();
  h.send('pointerdown', { pointerType: 'pen', x: 300, y: 200 });
  h.send('pointerup', { pointerType: 'pen', x: 300, y: 200 });
  assert.equal(d.getData().strokes.length, 0);
  d.undo(); assert.deepEqual(d.getData(), original);
  d.redo(); assert.equal(d.getData().strokes.length, 0);
});

test('cancel and lost capture preserve the last valid shape endpoint and release the pen state', t => {
  const h = surface(t), d = h.drawing;
  for (const [tool, ending] of [['rectangle', 'pointercancel'], ['arrow', 'lostpointercapture']]) {
    d.setTool(tool);
    h.send('pointerdown', { pointerId: 1, x: 100, y: 100 });
    h.send('pointermove', { pointerId: 1, x: 300, y: 250 });
    h.send(ending, { pointerId: 1, pointerType: '', clientX: 0, clientY: 0, pressure: 0 });
    const shape = d.getData().strokes.at(-1);
    assert.equal(shape.tool, tool);
    near(shape.points.at(-1).x, 300, 'Cancelled shape x'); near(shape.points.at(-1).y, 250, 'Cancelled shape y');
    assert.equal(d.penDown, false); assert.equal(d.pointers.size, 0); assert.equal(d.dirty, false);
  }
  assert.equal(d.getData().strokes.length, 2);
});

test('interrupting input preserves drawn ink and releases stale pointer ownership', t => {
  const h = surface(t), d = h.drawing;
  d.overlay.setPointerCapture = () => { throw new Error('Pointer is no longer capturable'); };
  h.send('pointerdown', { x: 210, y: 140 });
  h.send('pointermove', { x: 260, y: 190 });
  d.interruptInput();
  assert.equal(d.penDown, false);
  assert.equal(d.pointers.size, 0);
  near(d.getData().strokes[0].points.at(-1).x, 260, 'Last received position');
  h.send('pointermove', { x: 380, y: 200 });
  h.send('pointerdown', { x: 400, y: 220 });
  h.send('pointerup', { x: 450, y: 260 });
  assert.equal(d.getData().strokes.length, 2);
});

test('a pan-only tool configuration never starts an ink stroke', t => {
  const h = surface(t, { config: { tools: ['pan'] } });
  assert.equal(h.drawing.tool, 'pan');
  h.send('pointerdown', { clientX: 280, clientY: 280 });
  h.send('pointermove', { clientX: 310, clientY: 300 });
  h.send('pointerup', { clientX: 310, clientY: 300 });
  assert.equal(h.drawing.getData().strokes.length, 0);
  assert.equal(h.drawing.panX, 30);
});

test('pen-only mode locks the paper and read-only mode retains navigation', t => {
  const h = surface(t, { config: { penOnly: true } });
  h.drawing.setFingerDraw(true);
  assert.equal(h.drawing.fingerDraw, false);
  h.send('pointerdown', { pointerType: 'touch', clientX: 280, clientY: 280 });
  h.send('pointermove', { pointerType: 'touch', clientX: 310, clientY: 300 });
  h.send('pointerup', { pointerType: 'touch', clientX: 310, clientY: 300 });
  assert.equal(h.drawing.getData().strokes.length, 0);
  assert.equal(h.drawing.panX, 0); assert.equal(h.drawing.panY, 0);
  h.drawing.readOnly = true;
  h.send('pointerdown', { pointerType: 'pen', x: 100, y: 100 });
  h.send('pointermove', { pointerType: 'pen', x: 160, y: 120 });
  h.send('pointerup', { pointerType: 'pen', x: 160, y: 120 });
  assert.equal(h.drawing.getData().strokes.length, 0);
  assert.ok(h.drawing.panX > 0);
});

test('remote draft replacement preserves the view, resets undo, and never overrides active local ink', t => {
  const h = surface(t), d = h.drawing;
  h.send('pointerdown', { x: 100, y: 100 });
  h.send('pointerup', { x: 130, y: 120 });
  h.send('pointerdown', { x: 200, y: 200 });
  h.send('pointerup', { x: 240, y: 220 });
  d.undo();
  assert.ok(d.undoStack.length); assert.ok(d.redoStack.length);
  d.zoomAt(2.25);
  d.wheel(h.event({ deltaX: -45, deltaY: 32, ctrlKey: false, metaKey: false }));
  d.setColor('#345678'); d.setWidth(6);
  const view = { zoom: d.zoom, panX: d.panX, panY: d.panY, scale: d.scale, tool: d.tool, color: d.color, lineWidth: d.lineWidth };
  const remote = { width: 1000, height: 600, strokes: [{ id: 'other-device-stroke', tool: 'pen', color: '#167b73', width: 3, pressure: true, points: [{ x: 310, y: 190, p: .4 }, { x: 470, y: 270, p: .7 }] }] };
  const changeCount = h.changes.length;
  assert.equal(d.replaceData(remote), true);
  assert.deepEqual(d.getData(), remote);
  assert.deepEqual({ zoom: d.zoom, panX: d.panX, panY: d.panY, scale: d.scale, tool: d.tool, color: d.color, lineWidth: d.lineWidth }, view);
  assert.equal(h.changes.length, changeCount);
  assert.equal(d.undoStack.length, 0); assert.equal(d.redoStack.length, 0);
  d.undo(); d.redo();
  assert.deepEqual(d.getData(), remote);
  near(d.point(h.event({ x: 470, y: 270 })).x, 470, 'Replacement keeps logical x');
  near(d.point(h.event({ x: 470, y: 270 })).y, 270, 'Replacement keeps logical y');
  h.send('pointerdown', { x: 360, y: 310 });
  h.send('pointermove', { x: 400, y: 330 });
  const activeId = d.active.id;
  assert.equal(d.replaceData({ strokes: [] }), false);
  assert.equal(d.active.id, activeId);
  assert.deepEqual(d.getData(), remote);
  h.send('pointerup', { x: 440, y: 350 });
  assert.equal(d.getData().strokes.length, 2);
  assert.equal(d.getData().strokes[0].id, 'other-device-stroke');
  d.undo();
  assert.deepEqual(d.getData(), remote);
});

test('active pen rendering appends bounded work per frame and long strokes retain both endpoints', t => {
  const h = surface(t), d = h.drawing;
  let curves = 0, backgroundClears = 0, tipX;
  d.overlay.context.bezierCurveTo = () => curves++;
  d.tip.context.arc = x => { tipX = x; };
  d.base.context.clearRect = () => backgroundClears++;
  h.send('pointerdown', { x: 10, y: 20 });
  for (let i = 1; i <= 100; i++) h.send('pointermove', { x: 10 + i * 2, y: 20 + i });
  assert.equal(curves, 200, 'Each appended tapered segment draws its two edges once');
  near(tipX, 210, 'The temporary tip reaches the latest sample');
  const samples = Array.from({ length: 12001 }, (_, i) => h.event({ x: 1 + i % 998, y: 100 + i % 400, pressure: i % 2 ? .3 : .8 }));
  h.send('pointermove', { getCoalescedEvents: () => samples });
  assert.ok(d.active.points.length <= 12000);
  near(d.active.points[0].x, 10, 'Decimation preserves the first x');
  near(d.active.points.at(-1).x, 1 + 12000 % 998, 'Decimation preserves the latest x');
  h.send('pointerup', { x: 950, y: 540, pressure: 0 });
  const stroke = d.getData().strokes[0];
  near(stroke.points.at(-1).x, 950, 'Release preserves the final x');
  near(stroke.points.at(-1).y, 540, 'Release preserves the final y');
  assert.ok(Number.isFinite(stroke.startedAt));
  assert.ok(Math.abs(stroke.timeOrigin + stroke.points[0].t - stroke.startedAt) < 20);
  assert.equal(backgroundClears, 0, 'Finishing a stroke appends it without repainting previous work');
});

test('ordinary Pencil events preserve changing force on a LAN browser without coalesced events', t => {
  const { drawing, send } = surface(t);
  const radii = [];
  drawing.base.context.arc = (_x, _y, radius) => radii.push(radius);
  send('pointerdown', { x: 100, y: 100, pressure: .1 });
  send('pointermove', { x: 125, y: 100, pressure: .8, getCoalescedEvents() { throw new Error('unavailable'); } });
  send('pointerup', { x: 150, y: 100, pressure: 0 });
  const [stroke] = drawing.getData().strokes;
  assert.equal(stroke.pressure, true);
  assert.deepEqual(stroke.points.map(point => point.p), [.1, .8, .8]);
  assert.ok(radii.at(-1) > radii[0], 'Force must change visible ink width');
});

test('pen prediction is a short live preview and disappears at a turn without saving estimated points', t => {
  const h = surface(t), d = h.drawing;
  let tip;
  d.tip.context.arc = (x, y) => { tip = { x, y }; };
  function predicted(x, y) {
    return function () { return [h.event({ x, y, timeStamp: this.timeStamp + 12 })]; };
  }
  h.send('pointerdown', { x: 100, y: 120 });
  h.send('pointermove', { x: 112, y: 120 });
  h.send('pointermove', { x: 125, y: 120, getPredictedEvents: predicted(160, 120) });
  assert.ok(tip.x > 125 && (tip.x - 125) * d.scale <= 6.001);
  assert.deepEqual(d.active.points.map(p => p.x), [100, 112, 125]);
  h.send('pointermove', { x: 125, y: 131, getPredictedEvents: predicted(155, 121) });
  assert.equal(d.predictedTip, null);
  assert.deepEqual(tip, { x: 125, y: 131 });
  h.send('pointerup', { x: 124, y: 139 });
  assert.deepEqual(d.getData().strokes[0].points.map(({ x, y }) => [x, y]), [[100, 120], [112, 120], [125, 120], [125, 131], [124, 139]]);
});

test('fine ink smoothing reduces sideways wobble and preserves forward travel', t => {
  const h = surface(t), d = h.drawing;
  h.send('pointerdown', { x: 100, y: 100 });
  h.send('pointermove', { x: 102, y: 100 });
  h.send('pointermove', { x: 103, y: 101 });
  assert.equal(d.liveInk.sample.x, 103);
  assert.ok(d.liveInk.sample.y > 100 && d.liveInk.sample.y < 101);
  assert.deepEqual([d.liveInk.tip.x, d.liveInk.tip.y], [103, 101]);
  h.send('pointerup', { x: 103, y: 101 });
  assert.deepEqual(d.getData().strokes[0].points.map(({ x, y }) => [x, y]), [[100, 100], [102, 100], [103, 101]]);
});

test('opt-in change snapshots share old strokes while each snapshot keeps its own stroke list', t => {
  const h = surface(t, { copyChangeData: false });
  h.send('pointerdown', { x: 100, y: 120 });
  h.send('pointerup', { x: 150, y: 150 });
  h.send('pointerdown', { x: 230, y: 240 });
  h.send('pointerup', { x: 300, y: 270 });
  const [first, second] = h.changes;
  assert.equal(first.strokes.length, 1);
  assert.equal(second.strokes.length, 2);
  assert.equal(first.strokes[0], second.strokes[0]);
  h.drawing.undo();
  assert.equal(second.strokes.length, 2);
  assert.equal(h.changes.at(-1).strokes.length, 1);
  const copy = h.drawing.getData();
  copy.strokes[0].points[0].x = 0;
  assert.equal(first.strokes[0].points[0].x, 100);
});

test('valid legacy and missing pressure values always render finite radii', t => {
  const h = surface(t), radii = [];
  h.drawing.base.context.arc = (_x, _y, radius) => radii.push(radius);
  h.drawing.replaceData({ strokes: [{ id: 'legacy', tool: 'pen', color: '#167b73', width: 4, pressure: true, points: [
    { x: 30, y: 40 }, { x: 80, y: 60, pressure: .25 }, { x: 130, y: 90, p: .8 },
  ] }] });
  assert.equal(radii.length, 2, 'A smooth run only has endpoint caps');
  assert.ok(radii.every(radius => Number.isFinite(radius) && radius > 0));
  assert.ok(radii[1] > radii[0]);
});

test('a lightly written corner keeps its sampled vertex and stays legible', t => {
  const h = surface(t), caps = [];
  h.drawing.base.context.arc = (x, y, radius) => caps.push({ x, y, radius });
  h.drawing.replaceData({ strokes: [{ id: 'letter', tool: 'pen', color: '#167b73', width: 2, pressure: true, points: [
    { x: 50, y: 45, p: .05, t: 1 }, { x: 50, y: 55, p: .05, t: 9 }, { x: 60, y: 55, p: .05, t: 17 },
  ] }] });
  assert.deepEqual(caps.map(({ x, y }) => [x, y]), [[50, 45], [50, 55], [60, 55]]);
  assert.ok(caps.every(({ radius }) => radius >= .55 && radius < 1));
});

test('zero pressure stays light and an interrupted stationary contact does not leave a dot', t => {
  const h = surface(t), d = h.drawing, radii = [];
  d.overlay.context.arc = (_x, _y, radius) => radii.push(radius);
  h.send('pointerdown', { x: 220, y: 180, pressure: 0 });
  assert.equal(d.active.points[0].p, 0);
  assert.ok(radii[0] < d.lineWidth / 4);
  h.send('pointermove', { x: 220, y: 180, pressure: .25 });
  h.send('pointercancel', { x: 220, y: 180, pressure: 0 });
  assert.equal(d.getData().strokes.length, 0);
  assert.equal(h.changes.length, 0);

  h.send('pointerdown', { x: 220, y: 180, pressure: .25 });
  h.send('pointerup', { x: 220, y: 180, pressure: 0 });
  assert.equal(d.getData().strokes[0].points.length, 1, 'A deliberate tap still makes a dot');
});

test('the full image starts at the top, and filling the stage keeps the original paper coordinates', t => {
  const h = surface(t), d = h.drawing;
  h.rect.width = 810; h.rect.height = 986; d.resize();
  near(d.origin.y, 0, 'Full image starts at the top');
  near(d.width * d.scale, 810, 'Full image uses the available width');
  d.fit('fill');
  near(d.origin.y, 0, 'Filled paper starts at the top');
  near(d.height * d.scale, 986, 'Filled paper uses the available height');
  assert.ok(d.origin.x < 0, 'The sides of the wider sheet remain pannable');
  h.send('pointerdown', { x: 500, y: 211 });
  h.send('pointerup', { x: 500, y: 211 });
  const data = d.getData();
  assert.equal(data.width, 1000); assert.equal(data.height, 600);
  near(data.strokes[0].points[0].x, 500, 'Saved x');
  near(data.strokes[0].points[0].y, 211, 'Saved y');
});
