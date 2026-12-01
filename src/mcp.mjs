import { StringDecoder } from 'node:string_decoder';
import { SideInputClient, BridgeError } from './client.mjs';
import { PRODUCT_ID, PRODUCT_NAME, SAME_NETWORK_HINT, VERSION } from './config.mjs';
import { qrPng } from './qr.mjs';

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const INSTRUCTIONS = `Let Side Input start or reuse one local service on the configured port (default 43127). Use side_input_activate to offer the same open task again. Use side_input_open for new content or a new review round. Use a stable owner for this conversation and remember each returned id and revision. Pass that id as session_id when reading the reply. Reuse a stable request_id when retrying creation.
The user and agent decide when to send. Include a short request. For a screenshot to mark up, use annotate with image_path.
Show the link, computer address, and QR image. Use short lines in the user's language. Ask for a pairing code only when launch.requiresCode is true.
When the user says their markup has been sent, use side_input_result for that round. Combine the preview and notes with what the user just said in this conversation. An open status means the device has yet to send. A single wait lasts at most 25 seconds.
Keep concurrent session IDs separate. If you need to recover one, filter side_input_sessions by this conversation's owner and match the named round. Ask only when more than one task could be the one the user meant.
Read the result and any requested exports before using side_input_finish for that session. The temporary service shuts down after its last session is released. Standard tasks can be customized, including the controls, content and flow. Use live state updates to preserve an open custom page and its draft.`;

const str = description => ({ type: 'string', description });
const idProperty = str('Side Input task ID returned by side_input_open.');
const schema = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const tool = (name, description, properties, required = [], annotations = {}) => ({ name, description, inputSchema: schema(properties, required), annotations: { openWorldHint: false, ...annotations } });

export const TOOLS = [
  tool('side_input_status', 'Check the current service and its address. This tool does not start a service. Read pairing.required before giving the user a code.', { rotate_pairing: { type: 'boolean', description: 'Replace the pairing code on a running service when requested.' } }, [], { idempotentHint: false }),
  tool('side_input_open', 'Create a new Side Input task for review or editing on the user’s device. To offer an existing open task again, use side_input_activate. Remember the returned id and revision. Show chatText and the first-use QR image. Use image_path for annotate. Use config.options for choice. Use config.fields for controls. Use html_path or config.html for custom.', {
    kind: { type: 'string', enum: ['annotate', 'sketch', 'choice', 'controls', 'custom'] },
    title: str('Short user-facing title, normally in the user’s language.'),
    output_name: str('Optional name for the accepted result. Defaults to the task title.'),
    instructions: str('Short task context. Use ui.panel.text for a task-specific note shown on the device.'),
    owner: str('Stable opaque ID for this Agent conversation. Reuse it in every Side Input task in the conversation.'),
    show_qr: { type: 'boolean', description: 'Request or suppress the QR image explicitly. Default: show it for the first task for this owner.' },
    config: { type: 'object', description: 'annotate/sketch: width,height,colors,tools,pressure,penOnly. choice: multiple,options[{id,label,description?,image?}]. controls: fields[{id,type,label,value,min,max,step,options}]. custom: html,initialState.' },
    ui: { type: 'object', description: 'Optional work area controls. rename/send/download: booleans. panel: false or {title,text,image,notes,fields,actions}. toolbar: {primary,more,footer,header}, using built-in tool names or {id,label} buttons. Custom actions default below the Side Input header. See docs/API.md.' },
    metadata: { type: 'object', description: 'Optional project path, screenshot source, viewport or application metadata. No secrets.' },
    image_path: str('Absolute local PNG/JPEG/WebP file to upload for annotate. The client derives its pixel dimensions.'),
    html_path: str('Absolute local, self-contained HTML file for custom. Maximum 1 MiB; no external scripts/CDNs.'),
    activate: { type: 'boolean', description: 'Offer this session to the device immediately. Default true.' },
    request_id: str('Optional stable identifier to deduplicate a retried creation request.'),
  }, ['kind', 'title'], { destructiveHint: false, idempotentHint: false }),
  tool('side_input_sessions', 'List local sessions, or inspect one session without flooding context with raw pen samples. Use owner to filter the list. Every paired device shares this local workspace; owner is a routing label, not an access boundary.', {
    session_id: idProperty,
    owner: str('Filter list by the owner value used when creating the task.'),
    include_draft: { type: 'boolean', description: 'Include raw draft data only when needed. Large data is summarized; export preserves all points.' },
  }, [], { readOnlyHint: true, idempotentHint: true }),
  tool('side_input_update', 'Update the name, instructions or workspace UI without clearing drafts, replace config, or cancel an open task. For a custom app, pass state alone to push live data without remounting the app. Replacing config increments revision; existing drafts require explicit reset. Prefer a new task for a new visual round. Completed tasks cannot be rewritten.', {
    session_id: idProperty,
    title: str('New title.'), output_name: str('New result name. An empty string restores the task title as the default.'), instructions: str('New instructions.'),
    config: { type: 'object', description: 'Complete replacement config, not a deep merge.' },
    ui: { type: 'object', description: 'Replace the workspace UI settings without changing revision or remounting custom content. An empty object restores defaults.' },
    state: { type: 'object', description: 'Custom app live state, maximum 256 KiB. Pass alone with session_id; preserves revision, iframe and draft.' },
    status: { type: 'string', enum: ['cancelled'] },
    reset_draft: { type: 'boolean', description: 'Set true only when the user explicitly wants to discard an existing draft while replacing config. Prefer creating a new round.' },
  }, ['session_id'], { destructiveHint: true, idempotentHint: true }),
  tool('side_input_activate', 'Offer an existing open task and return its current link in chatText. The id, revision and draft are preserved. If the user is working on another task the device shows an invitation.', { session_id: idProperty }, ['session_id'], { destructiveHint: false, idempotentHint: true }),
  tool('side_input_result', 'Read a particular round by its session ID when the user says they have sent it. Drawing results include a preview, stroke counts and submitted text when available. Read full vectors with side_input_export. An open status means the user is still working. Wait at most 25 seconds.', {
    session_id: idProperty,
    wait_seconds: { type: 'integer', minimum: 0, maximum: 25, description: 'Bounded long-poll. Default 0.' },
    include_preview: { type: 'boolean', description: 'Include PNG image content if it is at most 1 MiB. Default true.' },
    finish: { type: 'boolean', description: 'Release this session after reading the final result. If the requested preview cannot be included, keep the session for a file export.' },
  }, ['session_id'], { idempotentHint: true }),
  tool('side_input_events', 'Read structured input events after a cursor, useful for controls and custom apps. Poll from a local program for continuous interaction; do not send each raw pointer sample to the language model.', {
    session_id: idProperty, after: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 100 },
  }, ['session_id'], { readOnlyHint: true, idempotentHint: true }),
  tool('side_input_note', 'Add the user’s text note to a specific session.', { session_id: idProperty, text: str('Exact explanation associated with this task.') }, ['session_id', 'text'], { destructiveHint: false, idempotentHint: false }),
  tool('side_input_delete_note', 'Remove a specific saved note from a Side Input session and its result when asked. Use the note ID in the session’s notes.', { session_id: idProperty, note_id: { type: 'integer', minimum: 1, description: 'ID of the saved note in this session.' } }, ['session_id', 'note_id'], { destructiveHint: true, idempotentHint: true }),
  tool('side_input_export', 'Write complete result JSON, notes and the annotated PNG when available into the local Side Input exports directory. Returns absolute paths for the agent to read or attach. The device cannot choose arbitrary filesystem paths.', { session_id: idProperty }, ['session_id'], { destructiveHint: false, idempotentHint: true }),
  tool('side_input_finish', 'Release a completed or cancelled session after you have consumed its result and copied any requested exports. When all sessions are finished the temporary service closes and removes its temporary files. Open sessions and explicitly persistent services are preserved.', { session_id: idProperty }, ['session_id'], { destructiveHint: true, idempotentHint: true }),
];

class RpcError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function validateArgs(input, definition) {
  if (input === undefined) input = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new RpcError(-32602, 'Tool arguments must be an object.');
  for (const key of definition.required ?? []) if (!(key in input)) throw new RpcError(-32602, `Missing argument: ${key}`);
  for (const [key, value] of Object.entries(input)) {
    const spec = definition.properties[key];
    if (!spec) throw new RpcError(-32602, `Unknown argument: ${key}`);
    const valid = spec.type === 'integer' ? Number.isInteger(value) : spec.type === 'object' ? value && typeof value === 'object' && !Array.isArray(value) : typeof value === spec.type;
    if (!valid) throw new RpcError(-32602, `Invalid ${key}: expected ${spec.type}.`);
    if (spec.enum && !spec.enum.includes(value)) throw new RpcError(-32602, `Invalid ${key}.`);
    if (spec.minimum !== undefined && value < spec.minimum || spec.maximum !== undefined && value > spec.maximum) throw new RpcError(-32602, `Out-of-range argument: ${key}`);
  }
  return input;
}

export function compactData(data, limit = 64000) {
  if (JSON.stringify(data ?? null).length <= limit) return data;
  if (Array.isArray(data?.strokes)) {
    return {
      summarized: true, width: data.width, height: data.height, text: data.text,
      strokeCount: data.strokes.length,
      pointCount: data.strokes.reduce((sum, stroke) => sum + (stroke.points?.length ?? 0), 0),
      strokes: data.strokes.slice(0, 100).map(stroke => ({ id: stroke.id, tool: stroke.tool, color: stroke.color, points: stroke.points?.length, first: stroke.points?.[0], last: stroke.points?.at(-1) })),
      detail: 'Use side_input_export for the complete vector data; the preview image shows all strokes.',
    };
  }
  return { summarized: true, bytes: Buffer.byteLength(JSON.stringify(data)), detail: 'Use side_input_export for the complete result.' };
}

function compactResultData(data, kind) {
  if ((kind !== 'annotate' && kind !== 'sketch') || !Array.isArray(data?.strokes)) return compactData(data);
  const note = typeof data.text === 'string' ? data.text : '';
  return {
    summarized: true, width: data.width, height: data.height,
    ...(note ? { text: note.slice(0, 8000) } : {}),
    ...(note.length > 8000 ? { textTruncated: true } : {}),
    strokeCount: data.strokes.length,
    pointCount: data.strokes.reduce((count, stroke) => count + stroke.points.length, 0),
  };
}

function compactSession(session, includeDraft = false) {
  const result = { ...session, config: { ...session.config } };
  if (result.config.html) { result.config.htmlBytes = Buffer.byteLength(result.config.html); delete result.config.html; }
  if (result.draft) result.draft = includeDraft ? { ...result.draft, data: compactData(result.draft.data) } : { savedAt: result.draft.savedAt, deviceId: result.draft.deviceId, available: true };
  if (result.result) result.result = { ...result.result, data: compactResultData(result.result.data, result.kind) };
  return result;
}

function openChatText(session, showQr) {
  const launch = session.launch;
  if (session.status !== 'open') return 'This task has ended.';
  if (!launch) return 'Task opened.';
  if (!launch.lanAvailable) return `No local network address found.\n${SAME_NETWORK_HINT}`;
  const ip = launch.ip.includes(':') ? `[${launch.ip}]` : launch.ip;
  return [
    ...(showQr ? ['Scan the QR code to open the task.'] : []),
    `[Open task](${launch.url})`,
    `Computer address \`${ip}:${launch.port}\``,
    SAME_NETWORK_HINT,
    ...(launch.requiresCode ? ['Enter the pairing code when prompted.'] : []),
  ].join('\n');
}

export async function callBridgeTool(client, name, input, signal) {
  const toolName = typeof name === 'string' ? name.replace(/^touchbridge_/, 'side_input_') : name;
  const definition = TOOLS.find(item => item.name === toolName);
  if (!definition) throw new RpcError(-32602, `Unknown tool: ${name}`);
  const args = validateArgs(input, definition.inputSchema);
  const options = { signal };
  let data;
  const images = [];
  switch (definition.name) {
    case 'side_input_status':
      try {
        const live = { ...options, start: false };
        if (args.rotate_pairing) await client.rotatePairing(live);
        data = await client.status(live);
      } catch (error) {
        if (!(error instanceof BridgeError) || error.code !== 'NOT_RUNNING') throw error;
        data = { running: false, chatText: 'Side Input is stopped.' };
      }
      break;
    case 'side_input_open': {
      const { image_path, html_path, request_id, output_name, show_qr, ...rest } = args;
      data = compactSession(await client.create({ ...rest, outputName: output_name, imagePath: image_path, htmlPath: html_path, ...(request_id ? { requestId: request_id } : {}) }, options));
      const showQr = data.status === 'open' && data.launch?.lanAvailable && (show_qr ?? data.launch.firstUse);
      if (showQr) images.push({ type: 'image', mimeType: 'image/png', data: qrPng(data.launch.url).toString('base64') });
      data.chatText = openChatText(data, showQr);
      break;
    }
    case 'side_input_sessions':
      if (args.session_id) data = compactSession(await client.get(args.session_id, options), args.include_draft);
      else { data = await client.list(options); if (args.owner) data.sessions = data.sessions.filter(session => session.owner === args.owner); }
      break;
    case 'side_input_update': {
      const { session_id, reset_draft, state, output_name, ...changes } = args;
      if (output_name !== undefined) changes.outputName = output_name;
      if (state !== undefined) {
        if (Object.keys(changes).length || reset_draft !== undefined) throw new RpcError(-32602, 'Pass state alone with session_id; use a separate call for structural changes.');
        data = await client.updateState(session_id, state, options); break;
      }
      if (reset_draft !== undefined) changes.resetDraft = reset_draft;
      if (!Object.keys(changes).length) throw new RpcError(-32602, 'Provide at least one change.');
      data = compactSession(await client.update(session_id, changes, options)); break;
    }
    case 'side_input_activate':
      data = compactSession(await client.activate(args.session_id, options));
      if (data.launch) data.chatText = openChatText(data, false);
      break;
    case 'side_input_result': {
      data = await client.result(args.session_id, { ...options, wait: args.wait_seconds ?? 0 });
      if (data.result) {
        let kind = data.kind;
        if (!kind && Array.isArray(data.result.data?.strokes)) {
          // A running service from before result responses included the task kind.
          try { kind = (await client.get(args.session_id, options)).kind; }
          catch (error) { if (signal?.aborted) throw error; }
        }
        data = { ...data, ...(kind ? { kind } : {}), result: { ...data.result, data: compactResultData(data.result.data, kind) } };
        if (args.include_preview !== false && data.result.previewUrl) {
          try {
            const preview = await client.request(data.result.previewUrl, { ...options, binary: true });
            if (preview.mime === 'image/png' && preview.buffer.length <= 1024 * 1024) images.push({ type: 'image', mimeType: preview.mime, data: preview.buffer.toString('base64') });
            else data.previewHint = 'Preview exceeds the inline image limit. Use side_input_export and view the PNG.';
          } catch (error) { if (signal?.aborted) throw error; data.previewHint = 'Preview unavailable; structured result was preserved. Use side_input_export.'; }
        }
      }
      if (args.finish && data.status !== 'open' && !data.previewHint) data.lifecycle = await client.finish(args.session_id, options);
      break;
    }
    case 'side_input_events': data = await client.events(args.session_id, { ...options, after: args.after ?? 0, limit: args.limit ?? 100 }); break;
    case 'side_input_note': data = await client.note(args.session_id, args.text, options); break;
    case 'side_input_delete_note': data = await client.deleteNote(args.session_id, args.note_id, options); break;
    case 'side_input_export': data = await client.export(args.session_id, options); break;
    case 'side_input_finish': data = await client.finish(args.session_id, options); break;
  }
  const message = data?.chatText ? [{ type: 'text', text: data.chatText }] : [];
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }, ...message, ...images], structuredContent: data && typeof data === 'object' && !Array.isArray(data) ? data : { value: data } };
}

/** A deliberately small stdio MCP server; its REST/SSE service is not an MCP HTTP endpoint. */
export function runMcp({ input = process.stdin, output = process.stdout, diagnostics = process.stderr, client = new SideInputClient(), maxConcurrent = 8 } = {}) {
  let initialized = false;
  let protocol = VERSIONS[0];
  let closed = false;
  let buffer = '';
  let discardUntilNewline = false;
  const decoder = new StringDecoder('utf8');
  const pending = new Map();
  const running = new Set();
  const MAX_LINE = 2 * 1024 * 1024;
  const keyOf = id => `${typeof id}:${id}`;
  let waitingForDrain = false;
  const resumeInput = () => { waitingForDrain = false; if (!closed) input.resume?.(); };
  const send = value => {
    if (closed || output.destroyed) return;
    if (output.writableLength > 8 * 1024 * 1024) { close(); return; }
    if (!output.write(`${JSON.stringify(value)}\n`) && !waitingForDrain) {
      waitingForDrain = true;
      input.pause?.();
      output.once('drain', resumeInput);
    }
  };
  const fail = (id, code, message) => send({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  let resolveFinished;
  const finished = new Promise(resolve => { resolveFinished = resolve; });
  const close = () => {
    if (closed) return;
    closed = true;
    for (const entry of pending.values()) entry.controller.abort();
    input.off('data', onData);
    input.pause?.();
    output.off('drain', resumeInput);
    Promise.allSettled([...running]).then(resolveFinished);
  };

  async function handle(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string' || ('id' in message && (typeof message.id !== 'string' && typeof message.id !== 'number' || typeof message.id === 'number' && !Number.isFinite(message.id)))) {
      fail(null, -32600, 'Invalid JSON-RPC request.'); return;
    }
    const { id, method, params } = message;
    if (id === undefined) {
      if (method === 'notifications/cancelled' && params && typeof params === 'object' && !Array.isArray(params) && 'requestId' in params) {
        const entry = pending.get(keyOf(params.requestId));
        if (entry) { entry.cancelled = true; entry.controller.abort(); }
      }
      return;
    }
    if (params !== undefined && (!params || typeof params !== 'object' || Array.isArray(params))) { fail(id, -32602, 'MCP params must be an object.'); return; }
    if (method === 'ping') { send({ jsonrpc: '2.0', id, result: {} }); return; }
    if (method === 'initialize') {
      if (initialized) { fail(id, -32600, 'Already initialized.'); return; }
      if (!params || typeof params.protocolVersion !== 'string' || !params.capabilities || typeof params.capabilities !== 'object' || Array.isArray(params.capabilities) || !params.clientInfo || typeof params.clientInfo.name !== 'string' || typeof params.clientInfo.version !== 'string') {
        fail(id, -32602, 'initialize requires protocolVersion, capabilities and clientInfo.'); return;
      }
      protocol = VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0];
      initialized = true;
      send({ jsonrpc: '2.0', id, result: { protocolVersion: protocol, serverInfo: { name: PRODUCT_ID, title: PRODUCT_NAME, version: VERSION }, capabilities: { tools: { listChanged: false } }, instructions: INSTRUCTIONS } });
      return;
    }
    // Newer clients can probe server/discover and then fall back to the 2025 handshake.
    if (!['tools/list', 'tools/call'].includes(method)) { fail(id, -32601, `Method not found: ${method}`); return; }
    if (!initialized) { fail(id, -32002, 'Initialize the MCP connection first.'); return; }
    if (method === 'tools/list') {
      if (params?.cursor) { fail(id, -32602, 'Unknown pagination cursor.'); return; }
      send({ jsonrpc: '2.0', id, result: { tools: TOOLS } }); return;
    }
    if (!params || typeof params.name !== 'string') { fail(id, -32602, 'tools/call requires a name.'); return; }
    const key = keyOf(id);
    if (pending.has(key)) { fail(id, -32600, 'Duplicate in-flight request ID.'); return; }
    if (pending.size >= maxConcurrent) { fail(id, -32000, 'Too many concurrent requests.'); return; }
    const entry = { controller: new AbortController(), cancelled: false };
    pending.set(key, entry);
    try {
      let result = await callBridgeTool(client, params.name, params.arguments, entry.controller.signal);
      if (protocol === '2024-11-05' || protocol === '2025-03-26') { result = { ...result }; delete result.structuredContent; }
      if (!entry.cancelled) send({ jsonrpc: '2.0', id, result });
    } catch (error) {
      if (!entry.cancelled) {
        if (error instanceof RpcError) fail(id, error.code, error.message);
        else {
          const detail = { error: error instanceof BridgeError ? error.code : 'TOOL_ERROR', message: error.message || 'Tool execution failed.' };
          send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(detail) }], isError: true } });
        }
      }
    } finally { pending.delete(key); }
  }

  function line(value) {
    if (!value.trim()) return;
    if (Buffer.byteLength(value) > MAX_LINE) { fail(null, -32600, 'Request exceeds 2 MiB.'); return; }
    let message;
    try { message = JSON.parse(value); } catch { fail(null, -32700, 'Parse error.'); return; }
    const task = handle(message).catch(error => diagnostics.write(`Side Input MCP: ${error.message}\n`));
    running.add(task);
    task.finally(() => running.delete(task));
  }

  function onData(chunk) {
    const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
    buffer += text;
    let index;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const current = buffer.slice(0, index); buffer = buffer.slice(index + 1);
      if (!discardUntilNewline) line(current);
      discardUntilNewline = false;
    }
    if (Buffer.byteLength(buffer) > MAX_LINE) {
      if (!discardUntilNewline) fail(null, -32600, 'Request exceeds 2 MiB.');
      discardUntilNewline = true; buffer = '';
    }
  }

  input.on('data', onData);
  input.once('end', close);
  input.once('error', close);
  output.once('error', close);
  return { finished, close };
}
