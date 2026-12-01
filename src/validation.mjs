import { defaultDrawingColors } from '../public/palette.js';

export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    Object.assign(this, { status, code, details });
  }
}
export function fail(message, code = 'INVALID_INPUT', status = 400) { throw new HttpError(status, code, message); }
export function object(value, label = 'Data') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} must be an object.`);
  return value;
}
export function text(value, label, max = 1000, fallback) {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'string' || value.length > max) fail(`${label} must be a string of at most ${max} characters.`);
  return value;
}
export function number(value, label, min, max, fallback) {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) fail(`${label} must be between ${min} and ${max}.`);
  return value;
}
export function bool(value, fallback = false) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') fail('Use true or false.');
  return value;
}
function list(value, label, max, min = 0) {
  if (!Array.isArray(value) || value.length > max || value.length < min) fail(`${label} must contain ${min} to ${max} items.`);
  return value;
}
export function jsonData(value, maxBytes = 1024 * 1024) {
  let nodes = 0;
  function walk(v, depth) {
    if (++nodes > 800000 || depth > 32) fail('The data is too large or deeply nested.');
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return;
    if (typeof v === 'number' && Number.isFinite(v)) return;
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    if (typeof v === 'object') {
      for (const [key, x] of Object.entries(v)) {
        if (key === '__proto__' || key === 'prototype' || key === 'constructor') fail('The data contains a reserved key.');
        walk(x, depth + 1);
      }
      return;
    }
    fail('Use valid JSON data.');
  }
  walk(value, 0);
  if (Buffer.byteLength(JSON.stringify(value)) > maxBytes) fail('The content is too large to send.', 'PAYLOAD_TOO_LARGE', 413);
  return value;
}
const HEX = /^#[0-9a-f]{6}$/i;
export function color(value, fallback = '#ffffff') {
  value = value ?? fallback;
  if (typeof value !== 'string' || !HEX.test(value)) fail('Use a six-digit hex color such as #2255cc.');
  return value;
}
export function assetUrl(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !/^\/api\/assets\/[a-zA-Z0-9_-]{6,80}$/.test(value)) fail('Upload the image before using it as an asset.');
  return value;
}
function identifier(value, label = 'ID') {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/.test(value)) fail(`${label} may contain letters, numbers, underscores, periods, colons, or hyphens.`);
  if (['__proto__', 'constructor', 'prototype'].includes(value)) fail('The ID is reserved.');
  return value;
}
function unique(items, key) {
  if (new Set(items.map(x => x[key])).size !== items.length) fail(`${key} must be unique.`);
  return items;
}
export const KINDS = ['annotate', 'sketch', 'choice', 'controls', 'custom'];
const TOOLS = ['pen', 'marker', 'rectangle', 'arrow', 'eraser', 'pan'];
const DRAWING_CONTROLS = [...TOOLS, 'colors', 'width', 'finger', 'undo', 'redo', 'fit', 'zoom', 'clear'];

export function validateConfig(kind, input = {}) {
  const c = object(input, 'config');
  if (kind === 'annotate' || kind === 'sketch') {
    const width = number(c.width, 'Canvas width', 1, 8192, 1200);
    const height = number(c.height, 'Canvas height', 1, 8192, 800);
    if (!Number.isInteger(width) || !Number.isInteger(height)) fail('Canvas dimensions must be integers.');
    if (width * height > 16777216) fail('The canvas may contain at most 16,777,216 pixels.');
    const tools = [...new Set(list(c.tools ?? ['pen', 'marker', 'rectangle', 'arrow', 'eraser', 'pan'], 'Tools', 6, 1))];
    if (tools.some(t => !TOOLS.includes(t))) fail('Unknown drawing tool.');
    const image = assetUrl(c.image);
    return { ...(image ? { image } : {}), width, height, background: color(c.background), tools,
      colors: list(c.colors ?? defaultDrawingColors, 'Colors', 12, 1).map(x => color(x)),
      pressure: bool(c.pressure, true), penOnly: bool(c.penOnly, false) };
  }
  if (kind === 'choice') {
    return { multiple: bool(c.multiple), options: unique(list(c.options, 'Options', 24, 1).map(v => {
      object(v, 'Options');
      return { id: identifier(v.id), label: text(v.label, 'Option label', 120), description: text(v.description, 'Option description', 2000, ''), ...(v.image ? { image: assetUrl(v.image) } : {}) };
    }), 'id') };
  }
  if (kind === 'controls') return { fields: validateFields(c.fields, { allowButton: true, limit: 32, minimum: 1 }) };
  if (kind === 'custom') {
    const html = text(c.html, 'HTML', 1024 * 1024);
    if (Buffer.byteLength(html) > 1024 * 1024) fail('HTML may not exceed 1 MiB.', 'PAYLOAD_TOO_LARGE', 413);
    return { html, initialState: jsonData(c.initialState === undefined ? {} : c.initialState, 256 * 1024) };
  }
  fail('Unknown task type.');
}

function validateFields(input, { allowButton = false, limit, minimum = 0 }) {
  return unique(list(input, 'Controls', limit, minimum).map(v => {
    object(v, 'Controls');
    const type = v.type;
    if (!['range', 'toggle', 'select', 'text', 'number'].includes(type) && !(allowButton && type === 'button')) fail('Unknown control type.');
    const field = { id: identifier(v.id), type, label: text(v.label, 'Control label', 120), placeholder: text(v.placeholder, 'Placeholder', 200, '') };
    if (type === 'range' || type === 'number') {
      field.min = number(v.min, 'Minimum', -1e9, 1e9, 0);
      field.max = number(v.max, 'Maximum', field.min + Number.EPSILON, 1e9, 100);
      if (field.max <= field.min) fail('The maximum must be greater than the minimum.');
      field.step = number(v.step, 'Step', 1e-9, 1e9, 1);
      field.value = number(v.value, 'Initial value', field.min, field.max, field.min);
    } else if (type === 'toggle') field.value = bool(v.value);
    else if (type === 'select') {
      field.options = unique(list(v.options, 'Select options', 64, 1).map(x => {
        object(x, 'Select options');
        return { value: text(x.value, 'Option value', 200), label: text(x.label, 'Option label', 200) };
      }), 'value');
      field.value = v.value ?? field.options[0].value;
      if (!field.options.some(x => x.value === field.value)) fail('The initial option does not exist.');
    } else if (type === 'text') field.value = text(v.value, 'Initial text', 8000, '');
    return field;
  }), 'id');
}

export function validateUI(kind, input) {
  if (input === undefined || input === null) return undefined;
  const ui = object(input, 'Workspace UI'), result = {};
  for (const key of ['rename', 'send', 'download']) if (ui[key] !== undefined) result[key] = bool(ui[key]);
  if (ui.panel === false) result.panel = false;
  else if (ui.panel !== undefined) {
    const panel = object(ui.panel, 'Notes panel'), next = {};
    if (panel.title !== undefined) next.title = text(panel.title, 'Panel title', 120).trim();
    if (panel.text !== undefined) next.text = text(panel.text, 'Panel text', 8000);
    if (panel.image !== undefined) {
      const image = assetUrl(panel.image);
      if (image) next.image = image;
    }
    if (panel.notes !== undefined) next.notes = bool(panel.notes);
    if (panel.fields !== undefined) next.fields = validateFields(panel.fields, { limit: 12 });
    if (panel.actions !== undefined) {
      next.actions = [...new Set(list(panel.actions, 'Panel actions', 2))];
      if (next.actions.some(action => !['activate', 'download'].includes(action))) fail('Unknown note panel action.');
    }
    result.panel = next;
  }
  if (ui.toolbar !== undefined) {
    const toolbar = object(ui.toolbar, 'Toolbar'), ids = new Set();
    const validateItems = items => list(items ?? [], 'Toolbar controls', 20).map(item => {
      let control = item;
      if (typeof item === 'string') {
        const drawingControl = ['annotate', 'sketch'].includes(kind) && DRAWING_CONTROLS.includes(item);
        if (!drawingControl && !(kind === 'custom' && item === 'zoom')) fail('Unknown workspace tool.');
      } else {
        object(item, 'Toolbar button');
        control = { id: identifier(item.id), label: text(item.label, 'Button label', 60).trim() };
        if (!control.label) fail('A button label is required.');
      }
      const key = typeof control === 'string' ? `tool:${control}` : `action:${control.id}`;
      if (ids.has(key)) fail('A toolbar control may appear only once.');
      ids.add(key);
      return control;
    });
    result.toolbar = { primary: validateItems(toolbar.primary), more: validateItems(toolbar.more) };
    if (toolbar.footer !== undefined) result.toolbar.footer = validateItems(toolbar.footer);
    if (toolbar.header !== undefined) result.toolbar.header = validateItems(toolbar.header);
  }
  if (!Object.keys(result).length) return undefined;
  return jsonData(result, 128 * 1024);
}

export function validateOutputName(value) {
  return text(value, 'Output name', 160).trim();
}

export function validateSession(input) {
  object(input);
  if (!KINDS.includes(input.kind)) fail(`kind must be one of ${KINDS.join(', ')}.`);
  const title = text(input.title, 'Task name', 160).trim();
  if (!title) fail('A task name is required.');
  const outputName = input.outputName === undefined ? '' : validateOutputName(input.outputName);
  const ui = validateUI(input.kind, input.ui);
  return { kind: input.kind, title, ...(outputName ? { outputName } : {}), ...(ui ? { ui } : {}), instructions: text(input.instructions, 'Instructions', 8000, ''), owner: text(input.owner, 'owner', 300, ''), config: validateConfig(input.kind, input.config), metadata: jsonData(input.metadata ?? {}, 16 * 1024) };
}

export function validateValues(config, input, partial = false) {
  const values = object(input, 'values');
  const result = {};
  for (const [id, v] of Object.entries(values)) {
    const f = config.fields.find(f => f.id === id);
    if (!f || f.type === 'button') fail('The result contains an unknown control.');
    if (f.type === 'range' || f.type === 'number') result[id] = number(v, f.label, f.min, f.max);
    else if (f.type === 'toggle') result[id] = bool(v);
    else if (f.type === 'text') result[id] = text(v, f.label, 8000);
    else if (f.type === 'select') {
      if (!f.options.some(x => x.value === v)) fail('The result contains an unknown option.');
      result[id] = v;
    }
  }
  if (!partial) for (const f of config.fields) if (f.type !== 'button' && !Object.hasOwn(result, f.id)) result[f.id] = f.value;
  return result;
}

export function validateFeedback(session, input, draft = false) {
  object(input, 'Result');
  jsonData(input, 3 * 1024 * 1024);
  if (session.kind === 'choice') {
    const selected = list(input.selected ?? [], 'Selected options', 24);
    if (new Set(selected).size !== selected.length || selected.some(id => !session.config.options.some(x => x.id === id))) fail('Selected options must be unique and valid.');
    if (!session.config.multiple && selected.length > 1) fail('Select only one option.');
    if (!draft && !selected.length) fail('Select at least one option.');
    return { selected, note: text(input.note, 'Notes', 8000, '') };
  }
  if (session.kind === 'controls') return { values: validateValues(session.config, input.values ?? {}), note: text(input.note, 'Notes', 8000, '') };
  if (session.kind === 'custom') return jsonData(input, 1024 * 1024);
  const strokes = list(input.strokes ?? [], 'Strokes', 5000);
  const ids = new Set();
  let count = 0;
  for (const s of strokes) {
    object(s, 'Strokes');
    const id = text(s.id, 'Stroke ID', 100);
    if (!id || ids.has(id)) fail('Each stroke needs a unique ID.');
    ids.add(id);
    if (!['pen', 'marker', 'rectangle', 'arrow'].includes(s.tool)) fail('Unknown stroke tool.');
    color(s.color);
    number(s.width, 'Stroke width', 0.05, 300);
    if (s.pressure !== undefined) bool(s.pressure);
    list(s.points, 'Points', 100000, 1);
    count += s.points.length;
    if (count > 100000) fail('Too many stroke points. Split the drawing into two tasks.');
    for (const p of s.points) {
      object(p, 'Points');
      number(p.x, 'x', -32768, 32768); number(p.y, 'y', -32768, 32768);
      if (p.p !== undefined) number(p.p, 'Pressure', 0, 1);
      if (p.pressure !== undefined) number(p.pressure, 'Pressure', 0, 1);
      if (p.tiltX !== undefined) number(p.tiltX, 'X tilt', -90, 90);
      if (p.tiltY !== undefined) number(p.tiltY, 'Y tilt', -90, 90);
      if (p.t !== undefined) number(p.t, 'Sample timestamp', 0, Number.MAX_SAFE_INTEGER);
    }
  }
  return { ...input, strokes, width: session.config.width, height: session.config.height };
}

export function validateEvent(session, input) {
  object(input);
  const type = text(input.type, 'Event type', 100);
  if (!/^[a-zA-Z][a-zA-Z0-9_.:-]*$/.test(type)) fail('Invalid event type.');
  let data = jsonData(input.data ?? {}, 64 * 1024);
  if (session.kind === 'controls' && (type === 'control.change' || type === 'control.action')) {
    object(data);
    const field = session.config.fields.find(f => f.id === data.id);
    if (!field) fail('The control does not exist.');
    if (type === 'control.action' && field.type !== 'button') fail('Only buttons can send control.action.');
    if (type === 'control.change') validateValues(session.config, { [data.id]: data.value }, true);
    if (data.values) data = { ...data, values: validateValues(session.config, data.values) };
  }
  const eventId = input.eventId === undefined ? undefined : text(input.eventId, 'Event ID', 160);
  if (eventId !== undefined && !eventId.trim()) fail('The event ID is required.');
  return { type, data, clientTime: input.clientTime === undefined ? null : number(input.clientTime, 'Client timestamp', 0, Number.MAX_SAFE_INTEGER), eventId };
}
