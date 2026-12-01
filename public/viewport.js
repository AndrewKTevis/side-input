const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function observeShellViewport(onResize) {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const root = document.documentElement;
  let frame = 0, applied = {};

  function update() {
    frame = 0;
    const { width, height, scale, offsetLeft: left, offsetTop: top } = viewport;
    if (!(width > 0 && height > 0 && scale > 0)) return;
    // Safari can restore a pinch scale after reload, outside the app's gesture handlers.
    // Keep the full shell visible at its usual size in the part of the page the browser exposes.
    const cropped = scale > 1.01 && width < root.clientWidth - 2;
    const fitScale = cropped ? 1 / scale : 1;
    const next = cropped ? {
      '--shell-scale': String(fitScale),
      '--shell-left': `${left}px`,
      '--shell-top': `${top}px`,
      '--shell-width': `${width * scale}px`,
      '--shell-height': `${height * scale}px`,
      '--shell-center-x': `${left + width / 2}px`,
    } : {};
    let changed = false;
    for (const [name, value] of Object.entries(next)) {
      if (applied[name] === value) continue;
      root.style.setProperty(name, value);
      changed = true;
    }
    for (const name of Object.keys(applied)) {
      if (name in next) continue;
      root.style.removeProperty(name);
      changed = true;
    }
    if (changed) root.toggleAttribute('data-fit-viewport', cropped);
    applied = next;
    onResize(fitScale, changed);
  }

  const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
  viewport.addEventListener('resize', schedule);
  viewport.addEventListener('scroll', schedule);
  window.addEventListener('resize', schedule);
  window.addEventListener('pageshow', schedule);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule(); });
  update();
}

// Layout scale changes the iframe's CSS viewport. The camera only moves the
// already laid-out frame inside its clipped container.
export class EmbeddedViewport {
  constructor(element, frame, onMagnification) {
    this.element = element;
    this.frame = frame;
    this.onMagnification = onMagnification;
    this.layoutScale = 1;
    this.scale = 1;
    this.x = this.y = 0;
    this.magnified = false;
    this.measure();
    this.setLayoutScale(1);
    if (typeof ResizeObserver === 'function') {
      this.observer = new ResizeObserver(() => { this.measure(); this.gesture = null; this.apply(); });
      this.observer.observe(element);
    }
  }

  setLayoutScale(scale) {
    this.layoutScale = clamp(scale, .5, 2);
    this.frame.style.width = this.frame.style.height = `${100 / this.layoutScale}%`;
    this.scale = 1;
    this.x = this.y = 0;
    this.gesture = null;
    this.apply();
  }

  measure() {
    this.width = this.element.clientWidth;
    this.height = this.element.clientHeight;
  }

  apply() {
    this.x = clamp(this.x, this.width * (1 - this.scale), 0);
    this.y = clamp(this.y, this.height * (1 - this.scale), 0);
    if (this.paintFrame) return;
    this.paintFrame = requestAnimationFrame(() => {
      this.paintFrame = 0;
      this.frame.style.transform = `translate3d(${this.x}px, ${this.y}px, 0) scale(${this.layoutScale * this.scale})`;
      const magnified = this.scale > 1;
      if (magnified !== this.magnified) {
        this.magnified = magnified;
        this.onMagnification(magnified);
      }
    });
  }

  handle(message) {
    if (message.action === 'end') { this.gesture = null; return; }
    if (message.action === 'pan') {
      if (this.scale <= 1 || !Number.isFinite(message.dx) || !Number.isFinite(message.dy)) return;
      this.x += message.dx;
      this.y += message.dy;
      this.apply();
      return;
    }
    if (message.action === 'change') {
      const start = this.gesture;
      if (!start || !Number.isFinite(message.scale) || !Number.isFinite(message.dx) || !Number.isFinite(message.dy)) return;
      this.scaleAt(start, message.scale, message.dx, message.dy);
      return;
    }
    if (!['start', 'wheel'].includes(message.action) || !Number.isFinite(message.x) || !Number.isFinite(message.y)) return;
    const start = {
      scale: this.scale, x: this.x, y: this.y,
      anchorX: clamp(message.x, 0, 1) * this.width,
      anchorY: clamp(message.y, 0, 1) * this.height,
    };
    if (message.action === 'start') this.gesture = start;
    else if (Number.isFinite(message.scale)) this.scaleAt(start, message.scale);
  }

  scaleAt(start, factor, dx = 0, dy = 0) {
    this.scale = clamp(start.scale * factor, 1, 4);
    this.x = start.x + dx + start.anchorX * (start.scale - this.scale);
    this.y = start.y + dy + start.anchorY * (start.scale - this.scale);
    this.apply();
  }

  destroy() { this.observer?.disconnect(); cancelAnimationFrame(this.paintFrame); }
}
