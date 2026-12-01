/* Local rendering stays independent of network round trips. All stored points use
 * the document's logical coordinates, never screen or device-pixel coordinates. */
const uid = () => { if (globalThis.crypto?.randomUUID) return crypto.randomUUID(); if (globalThis.crypto?.getRandomValues) return [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, '0')).join(''); return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`; };
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

function distanceToSegment(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const t = dx || dy ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy), 0, 1) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

function pressureOf(point) {
  const pressure = point.p ?? point.pressure;
  return Number.isFinite(pressure) ? clamp(pressure, 0, 1) : .5;
}

function stylusSample(touch, event, pointerId) {
  const { altitudeAngle, azimuthAngle = 0 } = touch;
  const slope = altitudeAngle > 0 ? 1 / Math.tan(altitudeAngle) : 0;
  return {
    pointerId, pointerType: 'pen', button: 0, timeStamp: event.timeStamp,
    clientX: touch.clientX, clientY: touch.clientY, pressure: touch.force,
    tiltX: Math.round(Math.atan(Math.cos(azimuthAngle) * slope) * 180 / Math.PI),
    tiltY: Math.round(Math.atan(Math.sin(azimuthAngle) * slope) * 180 / Math.PI),
    preventDefault() { if (event.cancelable) event.preventDefault(); },
  };
}

function penRadius(stroke, pressure) {
  return stroke.width / 2 * (stroke.pressure ? .48 + .73 * Math.sqrt(pressure) : 1);
}

function addCap(ctx, point, radius) {
  ctx.moveTo(point.x + radius, point.y);
  ctx.arc(point.x, point.y, radius, 0, 2 * Math.PI);
}

function midpoint(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, radius: (a.radius + b.radius) / 2 };
}

function addPenSegment(ctx, a, control, b, from, to) {
  const ax = from.y * a.radius, ay = -from.x * a.radius;
  const bx = to.y * b.radius, by = -to.x * b.radius;
  const cx = a.x + (control.x - a.x) * 2 / 3, cy = a.y + (control.y - a.y) * 2 / 3;
  const dx = b.x + (control.x - b.x) * 2 / 3, dy = b.y + (control.y - b.y) * 2 / 3;
  // Slight overlap prevents antialias seams between segments filled in separate frames.
  const overlap = .45;
  ctx.moveTo(a.x + ax - from.x * overlap, a.y + ay - from.y * overlap);
  ctx.lineTo(a.x + ax, a.y + ay);
  ctx.bezierCurveTo(cx + ax, cy + ay, dx + bx, dy + by, b.x + bx, b.y + by);
  ctx.lineTo(b.x - bx, b.y - by);
  ctx.bezierCurveTo(dx - bx, dy - by, cx - ax, cy - ay, a.x - ax, a.y - ay);
  ctx.lineTo(a.x - ax - from.x * overlap, a.y - ay - from.y * overlap);
  ctx.closePath();
}

function addPenTip(ctx, ink, prediction) {
  if (!ink.axis) return;
  addPenSegment(ctx, ink.end, midpoint(ink.end, ink.tip), ink.tip, ink.axis, ink.axis);
  let tip = ink.tip;
  if (prediction) {
    const dx = prediction.x - tip.x, dy = prediction.y - tip.y;
    const length = Math.hypot(dx, dy);
    if (length > 0) {
      const end = { ...prediction, radius: tip.radius };
      addPenSegment(ctx, tip, midpoint(tip, end), end, ink.axis, { x: dx / length, y: dy / length });
      tip = end;
    }
  }
  addCap(ctx, tip, tip.radius);
}

// The midpoint curve shares a tangent at every join. While drawing, commit
// only the part with two neighboring samples and paint the current tip separately.
function paintPen(ctx, stroke, ink, complete = true) {
  ctx.fillStyle = stroke.color;
  ctx.beginPath();
  const smoothingDistance = clamp(stroke.width * 1.1, 2.5, 6);
  const cornerDistance = clamp(stroke.width * .4, 1.15, 2.4);
  if (!ink) {
    const point = stroke.points[0], pressure = pressureOf(point);
    const sample = { x: point.x, y: point.y, radius: penRadius(stroke, pressure) };
    ink = { next: 1, sample, end: sample, tip: sample, pressure, axis: null, sampleTime: point.t };
    addCap(ctx, sample, sample.radius);
  }
  for (; ink.next < stroke.points.length; ink.next++) {
    const point = stroke.points[ink.next], previous = ink.sample;
    const dx = point.x - previous.x, dy = point.y - previous.y;
    const length = Math.hypot(dx, dy);
    const elapsed = clamp((point.t - ink.sampleTime) || 0, 0, 34);
    const response = Math.min(.82, .16 + elapsed * .014 + Math.min(length, 22) * .008);
    ink.sampleTime = point.t;
    ink.pressure += (pressureOf(point) - ink.pressure) * response;
    const radius = penRadius(stroke, ink.pressure);
    ink.tip = { x: point.x, y: point.y, radius };
    if (!length) continue;

    const from = ink.axis ?? { x: dx / length, y: dy / length };
    const forward = dx * from.x + dy * from.y;
    const corner = forward < length * .17 && length >= cornerDistance;
    const endpoint = complete && ink.next === stroke.points.length - 1;
    // Reduce sideways jitter in small moves without pulling the stroke back along its travel.
    const sideways = dy * from.x - dx * from.y;
    const correction = corner || endpoint || forward <= 0 ? 0 :
      sideways * .58 * Math.max(0, 1 - length / smoothingDistance);
    const x = dx + from.y * correction, y = dy - from.x * correction;
    const distance = Math.hypot(x, y), axis = { x: x / distance, y: y / distance };
    const sample = { x: previous.x + x, y: previous.y + y, radius };
    const end = midpoint(previous, sample);
    if (corner) {
      addPenSegment(ctx, ink.end, midpoint(ink.end, previous), previous, from, from);
      addCap(ctx, previous, previous.radius);
      addPenSegment(ctx, previous, midpoint(previous, end), end, axis, axis);
    } else {
      const control = ink.axis ? previous : midpoint(previous, end);
      addPenSegment(ctx, ink.end, control, end, from, axis);
    }
    Object.assign(ink, { sample, end, axis });
  }
  if (complete) addPenTip(ctx, ink);
  ctx.fill();
  return ink;
}

function paintStroke(ctx, stroke) {
  const points = stroke.points;
  if (!points?.length) return;
  if (stroke.tool === 'pen') return paintPen(ctx, stroke);
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = stroke.color;
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.lineWidth = stroke.width;
  const a = points[0], b = points[points.length - 1];
  if (stroke.tool === 'rectangle') {
    ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
  } else if (stroke.tool === 'arrow') {
    const angle = Math.atan2(b.y - a.y, b.x - a.x), len = Math.max(14, stroke.width * 4);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    ctx.moveTo(b.x - len * Math.cos(angle - .5), b.y - len * Math.sin(angle - .5));
    ctx.lineTo(b.x, b.y);
    ctx.lineTo(b.x - len * Math.cos(angle + .5), b.y - len * Math.sin(angle + .5));
    ctx.stroke();
  } else {
    if (stroke.tool === 'marker') ctx.globalAlpha = .3;
    ctx.beginPath();
    if (points.length === 1) { addCap(ctx, a, stroke.width / 2); ctx.fill(); }
    else {
      ctx.moveTo(a.x, a.y);
      for (let i = 1; i < points.length - 1; i++) {
        const point = points[i], next = points[i + 1];
        ctx.quadraticCurveTo(point.x, point.y, (point.x + next.x) / 2, (point.y + next.y) / 2);
      }
      ctx.lineTo(b.x, b.y); ctx.stroke();
    }
  }
  ctx.restore();
}

export class DrawingSurface {
  constructor(element, config = {}, data = {}, { onChange = () => {}, onView = () => {}, onError = () => {}, readOnly = false, fitMode = 'fit', copyChangeData = true } = {}) {
    this.element = element; this.config = config; this.onChange = onChange; this.onView = onView; this.onError = onError;
    this.copyChangeData = copyChangeData;
    this.readOnly = readOnly; this.width = config.width || data.width || 1200; this.height = config.height || data.height || 800;
    this.strokes = Array.isArray(data.strokes) ? structuredClone(data.strokes) : [];
    this.undoStack = []; this.redoStack = []; this.pointers = new Map(); this.active = null; this.erasures = [];
    this.penPointer = this.drawPointer = this.panPointer = null;
    this.stylusTouch = null;
    this.predictedTip = this.renderedPrediction = null;
    this.lastPenTime = -Infinity; this.gesture = null;
    this.tool = (config.tools || []).includes('pen') || !config.tools ? 'pen' : config.tools[0] || 'pan';
    this.toolStyles = new Map(); this.fingerDraw = false; this.fixedPenWidth = false;
    this.pressure = config.pressure !== false; this.fitMode = fitMode; this.zoom = 1; this.panX = 0; this.panY = 0; this.dpr = 1;
    this.base = document.createElement('canvas'); this.overlay = document.createElement('canvas'); this.tip = document.createElement('canvas');
    this.navigationPreview = document.createElement('canvas');
    this.navigationPreview.className = 'drawing-navigation';
    this.navigationPreview.hidden = this.previewNeedsPaint = true;
    this.navigationPreview.setAttribute('aria-hidden', 'true');
    this.base.className = 'drawing-canvas drawing-base'; this.overlay.className = 'drawing-canvas drawing-overlay';
    this.tip.className = 'drawing-canvas drawing-tip';
    this.tip.setAttribute('aria-hidden', 'true');
    this.overlay.setAttribute('aria-label', 'Writing area');
    this.overlay.tabIndex = 0;
    this.element.append(this.base, this.navigationPreview, this.overlay, this.tip);
    const blockBrowserGesture = event => { if (event.cancelable) event.preventDefault(); };
    // Keep the fallback local to the canvas for Safari's native scroll and zoom gestures.
    this.handlers = { gesturestart: blockBrowserGesture, gesturechange: blockBrowserGesture };
    for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) this.handlers[type] = event => this.handleTouch(event);
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture', 'wheel', 'contextmenu']) {
      this.handlers[type] = event => this[type](event);
    }
    for (const [type, handler] of Object.entries(this.handlers)) {
      this.overlay.addEventListener(type, handler, { passive: false });
    }
    this.resizeObserver = new ResizeObserver(() => this.resize()); this.resizeObserver.observe(element);
    this.resize();
    if (config.image) {
      const img = new Image(); this.imageLoading = true; this.imageFailed = false;
      img.onload = () => { this.imageLoading = false; if (!this.destroyed) { this.image = img; this.renderBase(); } };
      img.onerror = () => { this.imageLoading = false; this.imageFailed = true; if (!this.destroyed) this.onError('Could not load the background image. Check the connection and reopen the task.'); };
      img.src = config.image;
    }
  }

  resize() {
    if (this.destroyed) return;
    const width = Math.max(1, this.element.clientWidth), height = Math.max(1, this.element.clientHeight);
    for (const pointer of this.pointers.values()) pointer.box = null;
    // Cap pixel allocation to keep older iPads responsive.
    const dpr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(7e6 / (width * height)));
    if (width === this.viewWidth && height === this.viewHeight && dpr === this.dpr) return;
    this.viewWidth = width; this.viewHeight = height; this.dpr = dpr;
    this.constrainView();
    for (const c of [this.base, this.overlay, this.tip]) {
      c.width = Math.round(this.viewWidth * this.dpr); c.height = Math.round(this.viewHeight * this.dpr);
    }
    this.renderBase(undefined, false); this.renderLive(); this.notifyView();
  }

  get scale() {
    const fit = this.fitMode === 'fill' ? Math.max : Math.min;
    return fit(this.viewWidth / this.width, this.viewHeight / this.height) * this.zoom;
  }
  get alignedOrigin() {
    const scale = this.scale;
    return { x: (this.viewWidth - this.width * scale) / 2, y: Math.min(0, (this.viewHeight - this.height * scale) / 2) };
  }
  get origin() { const p = this.alignedOrigin; return { x: p.x + this.panX, y: p.y + this.panY }; }
  constrainView() {
    const base = this.alignedOrigin, scale = this.scale;
    const gutter = Math.min(56, Math.min(this.viewWidth, this.viewHeight) * .14);
    const limit = (offset, size, viewport) => {
      const remaining = viewport - size;
      return clamp(offset, Math.min(0, remaining) - gutter, Math.max(0, remaining) + gutter);
    };
    this.panX = limit(base.x + this.panX, this.width * scale, this.viewWidth) - base.x;
    this.panY = limit(base.y + this.panY, this.height * scale, this.viewHeight) - base.y;
  }
  clearCanvas(canvas) { const c = canvas.getContext('2d'); c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, canvas.width, canvas.height); return c; }
  transform(ctx) { const o = this.origin; ctx.setTransform(this.dpr * this.scale, 0, 0, this.dpr * this.scale, this.dpr * o.x, this.dpr * o.y); }
  clip(ctx) { ctx.beginPath(); ctx.rect(0, 0, this.width, this.height); ctx.clip(); }
  paintPaper(ctx) {
    ctx.fillStyle = this.config.background || '#ffffff';
    ctx.fillRect(0, 0, this.width, this.height);
    if (this.image) ctx.drawImage(this.image, 0, 0, this.width, this.height);
    for (const stroke of this.strokes) paintStroke(ctx, stroke);
  }
  renderBase(addedStroke, contentChanged = true) {
    if (this.viewportNeedsPaint || !this.navigationPreview.hidden) addedStroke = undefined;
    this.viewportNeedsPaint = false;
    this.previewNeedsPaint ||= contentChanged;
    const ctx = addedStroke ? this.base.getContext('2d') : this.clearCanvas(this.base);
    this.transform(ctx);
    if (!addedStroke) {
      const edge = 1 / this.scale;
      ctx.fillStyle = '#ccd4e0';
      ctx.fillRect(-edge, -edge, this.width + edge * 2, this.height + edge * 2);
    }
    ctx.save(); this.clip(ctx);
    if (addedStroke) paintStroke(ctx, addedStroke);
    else this.paintPaper(ctx);
    ctx.restore();
    if (!this.navigationPreview.hidden) {
      this.base.style.visibility = '';
      this.navigationPreview.hidden = true;
    }
  }
  renderNavigation() {
    // Reuse a bounded image of the whole sheet while moving. Redraw vectors at
    // the final view when the fingers lift, including any newly revealed edge.
    const preview = this.navigationPreview;
    if (this.previewNeedsPaint) {
      const ratio = Math.min(1, 2048 / Math.max(this.width, this.height), Math.sqrt(2e6 / (this.width * this.height)));
      const width = Math.max(1, Math.round(this.width * ratio)), height = Math.max(1, Math.round(this.height * ratio));
      if (preview.width !== width || preview.height !== height) { preview.width = width; preview.height = height; }
      const ctx = this.clearCanvas(preview);
      ctx.setTransform(width / this.width, 0, 0, height / this.height, 0, 0);
      this.paintPaper(ctx);
      this.previewNeedsPaint = false;
    }
    const { x, y } = this.origin, scale = this.scale;
    preview.style.transform = `translate(${x}px, ${y}px) scale(${this.width * scale / preview.width}, ${this.height * scale / preview.height})`;
    if (preview.hidden) { this.base.style.visibility = 'hidden'; preview.hidden = false; }
    this.viewportNeedsPaint = false;
  }
  renderLive(incremental = false) {
    const stroke = this.active;
    if (!stroke) this.predictedTip = null;
    const append = incremental && stroke?.tool === 'pen' && this.liveStrokeId === stroke.id && this.liveInk && this.liveInk.next <= stroke.points.length;
    if (append && this.liveInk.next === stroke.points.length) {
      if (this.predictedTip !== this.renderedPrediction) this.renderTip(stroke, this.liveInk);
      return;
    }
    const ctx = append ? this.overlay.getContext('2d') : this.clearCanvas(this.overlay);
    this.transform(ctx); ctx.save(); this.clip(ctx);
    this.liveInk = stroke?.tool === 'pen' ? paintPen(ctx, stroke, append ? this.liveInk : null, false) : null;
    if (stroke && !this.liveInk) paintStroke(ctx, stroke);
    ctx.restore();
    this.liveStrokeId = stroke?.id || null;
    this.renderTip(stroke, this.liveInk);
  }

  renderTip(stroke, ink) {
    clearTimeout(this.predictionTimer);
    const prediction = this.renderedPrediction = this.predictedTip;
    if (!this.tipBounds && !ink?.axis) return;
    const ctx = this.tip.getContext('2d');
    if (this.tipBounds) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(...this.tipBounds);
      this.tipBounds = null;
    }
    if (!ink?.axis) return;
    const { tip: sample, end } = ink, { x, y } = this.origin, scale = this.dpr * this.scale;
    const tip = prediction ?? sample;
    const margin = Math.max(sample.radius, end.radius) * scale + scale + 2;
    const left = Math.floor(Math.min(sample.x, end.x, tip.x) * scale + x * this.dpr - margin);
    const top = Math.floor(Math.min(sample.y, end.y, tip.y) * scale + y * this.dpr - margin);
    const right = Math.ceil(Math.max(sample.x, end.x, tip.x) * scale + x * this.dpr + margin);
    const bottom = Math.ceil(Math.max(sample.y, end.y, tip.y) * scale + y * this.dpr + margin);
    this.tipBounds = [left, top, right - left, bottom - top];
    this.transform(ctx); ctx.save(); this.clip(ctx);
    ctx.fillStyle = stroke.color; ctx.beginPath(); addPenTip(ctx, ink, prediction); ctx.fill();
    ctx.restore();
    if (prediction) this.predictionTimer = setTimeout(() => {
      if (this.predictedTip !== prediction) return;
      this.predictedTip = null;
      this.scheduleLive();
    }, 34);
  }
  scheduleLive() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (this.viewportNeedsPaint) {
        if (this.gesture || this.panPointer !== null) this.renderNavigation();
        else { this.renderBase(undefined, false); this.renderLive(); }
        this.notifyView();
      } else this.renderLive(true);
    });
  }
  scheduleViewportPaint() { this.viewportNeedsPaint = true; this.scheduleLive(); }
  notifyView() { this.onView({ zoom: this.zoom, fitMode: this.fitMode, canUndo: !!this.undoStack.length, canRedo: !!this.redoStack.length, count: this.strokes.length }); }
  setTool(tool) {
    this.interruptInput();
    this.tool = tool;
    this.overlay.style.cursor = tool === 'pan' ? 'grab' : tool === 'eraser' ? 'cell' : 'crosshair';
  }
  styleFor(tool = this.tool) {
    let style = this.toolStyles.get(tool);
    if (!style) {
      style = { color: this.config.colors?.[0] || '#e6635a', width: tool === 'marker' ? 20 : 4 };
      this.toolStyles.set(tool, style);
    }
    return style;
  }
  get color() { return this.styleFor().color; }
  get lineWidth() { return this.styleFor().width; }
  setColor(color) { this.styleFor().color = color; }
  setWidth(width) { this.styleFor().width = width; }
  setFingerDraw(enabled) { this.fingerDraw = !!enabled && !this.config.penOnly; }
  setFixedPenWidth(enabled) { this.fixedPenWidth = this.pressure && !!enabled; }
  getData({ copyPoints = true } = {}) {
    // Committed stroke objects are no longer edited. The app can share them
    // until it takes the durable draft snapshot, avoiding a full copy on lift.
    return { width: this.width, height: this.height, strokes: copyPoints ? structuredClone(this.strokes) : this.strokes.slice() };
  }
  get dirty() { return !!this.active || !!this.erasures.length; }
  get penDown() { return this.penPointer !== null; }
  get navigationMode() { return this.readOnly || this.tool === 'pan'; }
  get usesPenPressure() { return this.pressure && !this.fixedPenWidth && this.tool === 'pen'; }
  acceptsTouch(event) {
    // Pencil input owns the canvas. A fresh touch immediately after lift-off can
    // still be the resting hand, including when finger drawing was enabled.
    return !this.penDown && event.timeStamp - this.lastPenTime >= 280 && (this.navigationMode || !this.config.penOnly);
  }
  replaceData(data = {}) {
    if (this.dirty) return false;
    this.strokes = Array.isArray(data.strokes) ? structuredClone(data.strokes) : [];
    // Remote changes establish a new baseline; old undo records must never
    // remove another device's strokes. Keep the current viewport and tools.
    this.undoStack = []; this.redoStack = [];
    this.renderBase(); this.renderLive(); this.notifyView();
    return true;
  }

  local(e, box = this.overlay.getBoundingClientRect()) {
    // The shell can be scaled to fit the visible browser viewport after a reload.
    return { x: (e.clientX - box.left) * this.viewWidth / (box.width || 1),
      y: (e.clientY - box.top) * this.viewHeight / (box.height || 1) };
  }
  point(e, box) {
    const p = this.local(e, box), o = this.origin;
    const pressure = this.active?.pressure ?? (this.usesPenPressure && e.pointerType === 'pen');
    return { x: Math.round(clamp((p.x - o.x) / this.scale, 0, this.width) * 100) / 100,
      y: Math.round(clamp((p.y - o.y) / this.scale, 0, this.height) * 100) / 100,
      p: pressure ? Math.round(pressureOf(e) * 1000) / 1000 : .5,
      tiltX: e.tiltX || 0, tiltY: e.tiltY || 0, t: Math.round(e.timeStamp) };
  }
  within(e) { const p = this.local(e), o = this.origin; return p.x >= o.x && p.y >= o.y && p.x <= o.x + this.width * this.scale && p.y <= o.y + this.height * this.scale; }
  contextmenu(e) { e.preventDefault(); }
  handleTouch(event) {
    const touch = Array.from(event.changedTouches).find(point => point.touchType === 'stylus' && point.target === this.overlay);
    if ((touch || event.type === 'touchmove') && event.cancelable) event.preventDefault();
    const contact = this.stylusTouch;
    if (event.type === 'touchstart' && touch) {
      if (contact?.identifier === touch.identifier) return;
      const pointerId = this.penPointer ?? `stylus:${touch.identifier}`;
      if (!this.penDown) this.pointerdown(stylusSample(touch, event, pointerId));
      this.stylusTouch = { identifier: touch.identifier, pointerId, pointerMoved: false };
    } else if (contact && touch?.identifier === contact.identifier) {
      if (event.type === 'touchmove') {
        // Prefer coalesced Pointer Events. The stylus Touch can fill gaps in that stream.
        if (!contact.pointerMoved) this.pointermove(stylusSample(touch, event, contact.pointerId));
        contact.pointerMoved = false;
      } else {
        this.stylusTouch = null;
        this.endPointer(stylusSample(touch, event, contact.pointerId), event.type === 'touchend');
      }
    } else if (contact && !Array.from(event.touches).some(point => point.identifier === contact.identifier)) {
      this.stylusTouch = null;
      this.endPointer({ pointerId: contact.pointerId, timeStamp: event.timeStamp, preventDefault() {} }, false);
    }
  }
  pointerdown(e) {
    const type = e.pointerType || 'mouse', id = e.pointerId;
    if (e.button !== undefined && e.button !== 0 && type !== 'touch') return;
    e.preventDefault();
    if (type === 'touch' && (!this.acceptsTouch(e) || this.pointers.size >= 2)) return;
    const first = this.pointers.values().next().value;
    if (type === 'pen') {
      // Some browsers deliver both interfaces for the same pen contact.
      if (typeof this.stylusTouch?.pointerId === 'string') return;
      if (first?.type === 'touch') {
        this.cancelTouchInk();
        this.resetPointers();
      } else if (first) this.interruptInput();
      this.penPointer = id;
      this.lastPenTime = e.timeStamp;
    } else if (first && (first.type !== 'touch' || type !== 'touch' || this.pointers.has(id))) {
      return;
    }

    // An interrupted pointer may no longer be capturable when Safari dispatches it.
    if (typeof id === 'number') { try { this.overlay.setPointerCapture(id); } catch {} }
    const box = this.overlay.getBoundingClientRect(), pos = this.local(e, box);
    this.pointers.set(id, { ...pos, type, box, downX: pos.x, downY: pos.y, downAt: e.timeStamp });
    if (this.pointers.size > 1) {
      // Two fingers navigate the paper. A provisional one-finger edit is undone.
      this.cancelTouchInk();
      const deliberate = e.timeStamp - first.downAt <= 350 && Math.hypot(first.x - first.downX, first.y - first.downY) <= 14;
      if (!this.navigationMode && !this.fingerDraw && !deliberate) return;
      const start = this.touchGeometry();
      this.gesture = { distance: Math.max(start.distance, 1), zoom: this.zoom, anchor: this.paperPoint(start.center) };
      return;
    }
    if (this.navigationMode) { this.panPointer = id; this.lastPan = pos; return; }
    if (type === 'touch' && !this.fingerDraw) return;
    if (!this.within(e)) return;
    this.drawPointer = id;
    if (this.tool === 'eraser') { this.eraseAt(this.point(e)); return; }
    const startedAt = Date.now();
    this.active = { id: uid(), tool: this.tool, color: this.color,
      width: this.lineWidth,
      pressure: this.usesPenPressure && type === 'pen', pointerType: type,
      startedAt, timeOrigin: startedAt - e.timeStamp, points: [this.point(e)] };
    this.scheduleLive();
  }
  cancelTouchInk() {
    if (this.active?.pointerType === 'touch') { this.active = null; this.renderLive(); }
    if (this.erasures.length) {
      for (const { index, stroke } of [...this.erasures].reverse()) this.strokes.splice(index, 0, stroke);
      this.erasures = []; this.renderBase();
    }
    this.drawPointer = null; this.panPointer = null;
  }
  touchGeometry() {
    const points = [...this.pointers.values()].filter(p => p.type === 'touch').slice(0, 2);
    if (points.length !== 2) return null;
    return { distance: Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y),
      center: { x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2 } };
  }
  pointermove(e) {
    const pointer = this.pointers.get(e.pointerId);
    if (!pointer) return;
    const box = pointer.box ||= this.overlay.getBoundingClientRect(), pos = this.local(e, box);
    e.preventDefault();
    Object.assign(pointer, pos);
    if (pointer.type === 'pen') {
      this.lastPenTime = e.timeStamp;
      if (this.stylusTouch?.pointerId === e.pointerId) this.stylusTouch.pointerMoved = true;
    }
    if (pointer.type === 'touch' && this.pointers.size > 1) {
      if (this.gesture) {
        const start = this.gesture, next = this.touchGeometry();
        this.positionView(start.zoom * next.distance / start.distance, start.anchor, next.center);
        this.scheduleViewportPaint();
      }
      return;
    }
    if (this.navigationMode && this.panPointer === e.pointerId) {
      this.panX += pos.x - this.lastPan.x; this.panY += pos.y - this.lastPan.y; this.lastPan = pos;
      this.constrainView();
      this.scheduleViewportPaint(); return;
    }
    if (this.navigationMode || this.drawPointer !== e.pointerId) return;
    if (this.tool === 'eraser') { this.eraseAt(this.point(e, box)); return; }
    if (!this.active) return;
    if (['rectangle', 'arrow'].includes(this.active.tool)) this.active.points[1] = this.point(e, box);
    else {
      const previous = this.active.points.at(-1);
      let samples;
      try { samples = e.getCoalescedEvents?.(); } catch { /* The ordinary event still carries the input sample. */ }
      for (const sample of samples?.length ? samples : [e]) {
        const p = this.point(sample, box), last = this.active.points.at(-1);
        if (p.t >= last.t && (Math.hypot(p.x - last.x, p.y - last.y) >= .17 || Math.abs(p.p - last.p) > .025)) this.active.points.push(p);
      }
      this.boundActiveStroke();
      if (this.active.tool === 'pen' && pointer.type === 'pen') {
        this.predictedTip = previous !== this.active.points.at(-1) ? this.penPrediction(e, box) : null;
      }
    }
    this.scheduleLive();
  }
  penPrediction(event, box) {
    if (!event.getPredictedEvents || this.active.points.length < 3) return null;
    const points = this.active.points;
    const a = points.at(-3), b = points.at(-2), last = points.at(-1);
    const ax = b.x - a.x, ay = b.y - a.y, bx = last.x - b.x, by = last.y - b.y;
    const run = Math.hypot(bx, by), previous = Math.hypot(ax, ay);
    if (!previous || run * this.scale < 1.15 || ax * bx + ay * by < previous * run * .88) return null;
    let future;
    try { [future] = event.getPredictedEvents(); } catch { return null; }
    const delay = future?.timeStamp - event.timeStamp;
    if (!(delay > 0 && delay <= 24)) return null;
    const target = this.point(future, box), dx = target.x - last.x, dy = target.y - last.y;
    const distance = Math.hypot(dx, dy);
    if (!(distance > 0) || dx * bx + dy * by < distance * run * .92) return null;
    // A short extension follows a steady move. Only actual points are saved.
    const ratio = Math.min(1, 6 / (distance * this.scale), 1.3 * run / distance);
    return { x: last.x + dx * ratio, y: last.y + dy * ratio };
  }
  boundActiveStroke() {
    // Bound an uninterrupted stroke while preserving the first and latest points.
    while (this.active.points.length > 12000) {
      const points = this.active.points, last = points.at(-1);
      this.active.points = points.filter((_, index) => index % 2 === 0);
      if (this.active.points.at(-1) !== last) this.active.points.push(last);
      this.liveStrokeId = null;
    }
  }
  pointerup(e) { this.endPointer(e, true); }
  endPointer(e, appendEndpoint) {
    const pointer = this.pointers.get(e.pointerId);
    if (!pointer) return;
    e.preventDefault();
    const navigating = this.gesture || this.panPointer !== null;
    if (e.pointerId === this.drawPointer) {
      if (this.active && appendEndpoint) {
        const point = this.point(e), last = this.active.points[this.active.points.length - 1];
        if (!e.pressure) point.p = last.p;
        if (['rectangle', 'arrow'].includes(this.active.tool)) this.active.points[1] = point;
        else if (point.x !== last.x || point.y !== last.y) { this.active.points.push(point); this.boundActiveStroke(); }
      } else if (!appendEndpoint) this.discardStationaryStroke();
      this.finishStroke(); this.drawPointer = null;
    }
    if (this.penPointer === e.pointerId) { this.penPointer = null; this.lastPenTime = e.timeStamp; }
    this.pointers.delete(e.pointerId);
    if (this.panPointer === e.pointerId) this.panPointer = null;
    if (this.navigationMode && this.pointers.size === 1) {
      const [id, pos] = this.pointers.entries().next().value;
      this.panPointer = id; this.lastPan = pos;
    }
    this.gesture = null;
    if (navigating && this.panPointer === null) this.scheduleViewportPaint();
  }
  pointercancel(e) {
    if (this.stylusTouch?.pointerId === e.pointerId) {
      this.stylusTouch.pointerMoved = false;
      this.predictedTip = null;
      this.scheduleLive();
      return;
    }
    this.endPointer(e, false);
  }
  lostpointercapture(e) { if (!this.overlay.hasPointerCapture?.(e.pointerId)) this.pointercancel(e); }
  discardStationaryStroke() {
    if (!this.active) return;
    const first = this.active.points[0];
    if (this.active.points.every(point => point.x === first.x && point.y === first.y)) {
      this.active = null;
      this.renderLive();
    }
  }
  resetPointers() {
    const ids = [...this.pointers.keys()];
    this.pointers.clear();
    this.penPointer = this.drawPointer = this.panPointer = null;
    this.stylusTouch = null;
    this.gesture = null;
    if (!this.navigationPreview.hidden) this.scheduleViewportPaint();
    for (const id of ids) {
      try { if (this.overlay.hasPointerCapture?.(id)) this.overlay.releasePointerCapture(id); } catch {}
    }
  }
  interruptInput() {
    this.discardStationaryStroke();
    this.finishStroke();
    this.resetPointers();
  }
  finishStroke() {
    if (this.active) {
      const stroke = this.active; this.active = null; delete stroke.pointerType;
      this.strokes.push(stroke); this.record({ type: 'add', stroke });
      this.renderBase(stroke); this.renderLive(); this.changed();
    }
    if (this.erasures.length) { this.record({ type: 'erase', removed: this.erasures }); this.erasures = []; this.changed(); }
  }
  eraseAt(p) {
    const radius = 13 / this.scale;
    for (let i = this.strokes.length - 1; i >= 0; i--) {
      const s = this.strokes[i], a = s.points[0], b = s.points[s.points.length - 1];
      let points = s.points;
      if (s.tool === 'rectangle') points = [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }, a];
      let hit = points.length === 1 && Math.hypot(p.x - a.x, p.y - a.y) <= radius + s.width / 2;
      for (let j = 1; j < points.length && !hit; j++) hit = distanceToSegment(p, points[j - 1], points[j]) <= radius + s.width / 2;
      if (hit) { this.erasures.push({ index: i, stroke: s }); this.strokes.splice(i, 1); }
    }
    this.renderBase();
  }
  record(action) { this.undoStack.push(action); if (this.undoStack.length > 80) this.undoStack.shift(); this.redoStack = []; }
  changed() { this.notifyView(); this.onChange(this.getData({ copyPoints: this.copyChangeData })); }
  undo() {
    this.finishStroke(); const a = this.undoStack.pop(); if (!a) return;
    if (a.type === 'add') this.strokes = this.strokes.filter(s => s.id !== a.stroke.id);
    else for (const { index, stroke } of [...a.removed].reverse()) this.strokes.splice(index, 0, stroke);
    this.redoStack.push(a); this.renderBase(); this.changed();
  }
  redo() {
    const a = this.redoStack.pop(); if (!a) return;
    if (a.type === 'add') this.strokes.push(a.stroke);
    else { const ids = new Set(a.removed.map(r => r.stroke.id)); this.strokes = this.strokes.filter(s => !ids.has(s.id)); }
    this.undoStack.push(a); this.renderBase(); this.changed();
  }
  clear() {
    this.finishStroke(); if (!this.strokes.length) return;
    this.record({ type: 'erase', removed: this.strokes.map((stroke, index) => ({ index, stroke })).reverse() });
    this.strokes = []; this.renderBase(); this.changed();
  }
  fit(mode = 'fit') { this.fitMode = mode; this.zoom = 1; this.panX = this.panY = 0; this.renderBase(undefined, false); this.renderLive(); this.notifyView(); }
  resizePaper(zoom) { this.zoomAt(zoom, { x: this.viewWidth / 2, y: 0 }); }

  paperPoint(point) {
    const origin = this.origin, scale = this.scale;
    return { x: (point.x - origin.x) / scale, y: (point.y - origin.y) / scale };
  }

  positionView(zoom, anchor, destination) {
    this.zoom = clamp(zoom, .25, 8);
    const aligned = this.alignedOrigin;
    this.panX = destination.x - anchor.x * this.scale - aligned.x;
    this.panY = destination.y - anchor.y * this.scale - aligned.y;
    this.constrainView();
  }

  zoomAt(zoom, p = { x: this.viewWidth / 2, y: this.viewHeight / 2 }, render = true) {
    this.positionView(zoom, this.paperPoint(p), p);
    if (render) { this.renderBase(undefined, false); this.renderLive(); this.notifyView(); }
  }
  wheel(e) {
    e.preventDefault();
    if (this.penDown || this.drawPointer !== null) return;
    const factor = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.viewHeight : 1;
    if (e.ctrlKey || e.metaKey) this.zoomAt(this.zoom * Math.exp(-e.deltaY * factor * .008), this.local(e), false);
    else { this.panX -= e.deltaX * factor; this.panY -= e.deltaY * factor; this.constrainView(); }
    this.scheduleViewportPaint();
  }
  exportPreview() {
    this.finishStroke();
    if (this.config.image && !this.image) { const error = new Error(this.imageFailed ? 'Could not load the background image. Reopen the task before sending.' : 'The background image is still loading. Wait before sending.'); error.code = 'IMAGE_NOT_READY'; throw error; }
    const c = document.createElement('canvas');
    const ratio = Math.min(1, 1800 / Math.max(this.width, this.height));
    c.width = Math.max(1, Math.round(this.width * ratio)); c.height = Math.max(1, Math.round(this.height * ratio));
    const ctx = c.getContext('2d'); ctx.scale(ratio, ratio); this.paintPaper(ctx);
    let preview = c.toDataURL('image/png'), previous = c;
    // Keep the preview inside the server's 8 MiB decoded limit even for noisy
    // photographs. Vector coordinates remain at the original resolution.
    while ((preview.length - 22) * .75 > 8 * 1024 * 1024 && Math.max(previous.width, previous.height) > 300) {
      const next = document.createElement('canvas'); next.width = Math.max(1, Math.floor(previous.width * .75)); next.height = Math.max(1, Math.floor(previous.height * .75));
      next.getContext('2d').drawImage(previous, 0, 0, next.width, next.height);
      preview = next.toDataURL('image/png'); previous = next;
    }
    if (!preview.startsWith('data:image/png;base64,')) throw new Error('Could not export the image. Reopen the task and try again.');
    return preview;
  }
  destroy() {
    this.destroyed = true; cancelAnimationFrame(this.frame); clearTimeout(this.predictionTimer); this.resizeObserver.disconnect();
    for (const [type, handler] of Object.entries(this.handlers)) this.overlay.removeEventListener(type, handler);
    this.base.remove(); this.navigationPreview.remove(); this.overlay.remove(); this.tip.remove(); this.pointers.clear();
  }
}
