# API

Use local stdio MCP from an agent or import `SideInputClient` from `sdk/node.mjs`. Both use the same local service. The browser handles drawing and touch input.

## Open and collect a task

```js
import { SideInputClient } from './sdk/node.mjs';

const pad = new SideInputClient();
const task = await pad.create({
  kind: 'annotate',
  title: 'Review the homepage',
  outputName: 'Homepage markup',
  owner: 'site:review',
  imagePath: '/absolute/path/to/screenshot.png',
  metadata: { viewport: { width: 1440, height: 900 }, page: '/' },
});
console.log(task.launch.url);

const reply = await pad.result(task.id, { wait: 25 });
if (reply.status === 'completed') {
  const exported = await pad.export(task.id);
  console.log(exported.files);
  // Copy any files you need before calling finish.
}
```

By default, `create()` offers the task on the device. Use `activate: false` to queue it without an offer. Another task remains open while the offer is visible. Use `activate(id)` or `side_input_activate` to offer the same task again with its draft intact.

`launch.url` opens the task. `launch.baseUrl` opens the computer's queue or its only pending task. `qrPng(launch.url)` makes a PNG. MCP includes a QR image on first use when a LAN address is available. Use `show_qr` to override that choice.

`title` names the pending task. `outputName` optionally names the result and defaults to `title`. Update either name without changing the revision. The MCP argument is `output_name`.

## Task types

| Kind | Configuration | Result |
| --- | --- | --- |
| `sketch` | `width`, `height`, `background`, `tools`, `colors`, `pressure`, `penOnly` | `{width, height, strokes, text?}` |
| `annotate` | Sketch settings plus `image`, or SDK `imagePath` | Drawing with the original logical coordinates |
| `choice` | `multiple` and up to 24 `options` with `id`, `label`, optional `description` and `image` | `{selected, note}` |
| `controls` | Up to 32 `fields` with `id`, `label`, and `type` | `{values, note}` |
| `custom` | `htmlPath` or `config.html`, plus optional `config.initialState` | JSON supplied by the page |

See [runnable examples](../examples/README.md) for whole tasks. Use stable IDs for options and controls. Control types are `range`, `number`, `toggle`, `select`, `text`, and `button`. Values change through `control.change`. Buttons emit `control.action` and are excluded from final values.

Strokes carry `id`, `tool`, `color`, `width`, `pressure`, and `points`. A point has logical `x` and `y`, optional pressure `p` from 0 to 1, tilt, and the monotonic event time `t`. Use the logical canvas size when relating strokes to source content. The PNG preview can be smaller. Task notes are included separately in `notes`.

Drawing accepts PNG, JPEG, and WebP files up to 12 MiB, 8,192 px per side, and 16,777,216 pixels. JPEG dimensions account for EXIF orientation. To use an image in a choice or note panel, upload it with `uploadImage()` and use the returned asset URL.

## Toolbars and notes

Set `ui` when creating a task. `update(id, { ui })` replaces its UI while preserving the revision, draft, and open iframe. Use an empty object to restore defaults.

```js
await pad.create({
  kind: 'sketch',
  title: 'Sketch the layout',
  ui: {
    toolbar: {
      primary: ['pen', 'marker', 'eraser', 'arrow', 'undo', 'pan', 'colors', 'width'],
      more: ['finger', 'rectangle', 'redo', 'fit', 'clear'],
    },
    panel: {
      title: 'Review notes',
      fields: [{ id: 'change', type: 'text', label: 'What should change?' }],
    },
  },
});
```

- `toolbar.primary` and `toolbar.more` set the common and overflow tools. Drawing tools use the header's drawing toolbar. Custom buttons default to a row below the header. `toolbar.header` and `toolbar.footer` set explicit placement.
- A custom button is `{id, label}`. A click emits `workspace.action` and reaches the custom page through `SideInput.onAction()`.
- Pinch and drag to navigate the workspace. Add `footer: ['zoom']` for optional zoom buttons. On a custom page these change layout scale. The displayed percentage resets it. For older configurations, `primary: ['zoom']` without `footer` still uses the footer.
- Drawing tools include `pen`, `marker`, `rectangle`, `arrow`, `eraser`, `pan`, `colors`, `width`, `finger`, `undo`, `redo`, `fit`, `zoom`, and `clear`. Tap the selected ink tool again for color and width. Pressure is on for the pen by default in pressure-enabled tasks. **Ballpoint pen** fixes the width of new pen strokes.
- `panel: false` hides the notes panel. Otherwise the panel can specify `title`, `text`, an uploaded `image`, `fields`, and `actions`. Fields use the control configuration without buttons. Use `notes: true` to show free text alongside fields. Put a short task prompt in `panel.text` when needed. Top-level `instructions` stays in the task record.
- Each **Add** saves a note with text or `data.values`. Devices can delete their own notes. Local agents can use `deleteNote(id, noteId)` or `side_input_delete_note`.
- Use `rename: false`, `send: false`, or `download: false` to hide the relevant actions. The host still shows **Sent** after a custom page submits directly. When enabled, downloads appear in the notes panel.

## Live updates

Use `updateState(id, state)` for a custom page. It keeps the iframe and draft. A full config change increments `revision` and requires explicit `resetDraft: true` if a draft exists. Use a new task for a new review. [Custom pages](CUSTOM_APPS.md)

`changes({ signal, lastEventId, idleTimeout })` opens one SSE connection and yields change hints. Reconnect in the caller and use each `sync` hint to refresh state. A connection has 10 seconds to open and times out after 45 seconds of idle by default. The server sends a heartbeat every 15 seconds. The caller can abort its subscription.

Read task events with `events(id, { after, limit })`, advance to `nextCursor`, and check `truncated` before replaying. The log holds 512 events per task. Keep your own record if you need more. Use a local program for continuous input and send the agent the semantic result.

## Writes and lifetime

- States are `open`, `completed`, and `cancelled`. Collect by task ID and `revision`. The first accepted submission is final. A later review uses a new task.
- Use `requestId` for creation within an `owner`, `submissionId` for sending, `eventId` for events and notes, and `saveId` for drafts. Retry with the same ID and body. Reusing an ID with different content returns `409 IDEMPOTENCY_CONFLICT`.
- Include `revision` with writes to a task. Include `baseDraftVersion` for draft and submit requests to detect another device's changes. A stale revision or draft returns `409` and leaves the newer content intact.
- A paired device can see the computer's pending queue. Filter by `owner` to recover tasks for a conversation.
- MCP and the default SDK use a shared temporary service. After collecting and copying exports, call `finish(id)` or `side_input_finish`. The service cleans up after the last task is finished. An inactive pending task can time out after 30 minutes. Uncollected results are kept for 10 minutes once all tasks are closed. Temporary exports last until service exit.

## HTTP endpoints

Use the local management token for agent requests over loopback. The browser obtains a separate device token through pairing. The default listener accepts direct pairing from the same private subnet. Pairing protection can require a six-digit code. HTTP is for a trusted LAN. HTTPS uses certificates provided by the caller.

Requests use JSON unless indicated below. Errors use `{ error: { code, message, details? } }`.

| Method and path | Use |
| --- | --- |
| `GET /api/health` | Service and version |
| `POST /api/pair` | Pair with `{code?,name?,capabilities?}` |
| `POST /api/logout` | Disconnect the device |
| `GET /api/state` | Device identity, pending tasks, and active entry |
| `GET /api/events` | SSE change hints |
| `GET /api/admin/status` | Address, pairing settings, and device list |
| `PATCH /api/admin/pairing` | Set `{required}` |
| `POST /api/admin/pairing` | Rotate the pairing code |
| `DELETE /api/admin/devices/:id` | Revoke a device |
| `POST /api/admin/shutdown` | Stop from loopback |
| `POST /api/assets` | Upload image bytes or `{name,mime,data}` with Base64 |
| `GET /api/assets/:id` | Read an asset with device or admin auth |
| `GET /api/sessions` | List tasks |
| `POST /api/sessions` | Create a task and return `launch` |
| `GET /api/sessions/:id` | Read a task |
| `PATCH /api/sessions/:id` | Update a task as admin |
| `PATCH /api/sessions/:id/names` | Update `{title?,outputName?}` |
| `POST /api/sessions/:id/activate` | Offer a pending task |
| `PUT /api/sessions/:id/draft` | Save `{revision,baseDraftVersion?,saveId?,data}` |
| `GET /api/sessions/:id/state` | Read live custom state |
| `POST /api/sessions/:id/state` | Set `{state}` as admin |
| `POST /api/sessions/:id/events` | Send `{revision,type,data,eventId?}` |
| `GET /api/sessions/:id/events?after=0` | Read ordered task events |
| `POST /api/sessions/:id/notes` | Add `{text?,values?,revision?,clientTime?,eventId?}` |
| `DELETE /api/sessions/:id/notes/:noteId` | Delete a note |
| `POST /api/sessions/:id/submit` | Send `{revision,baseDraftVersion?,submissionId,data,preview?}` |
| `GET /api/sessions/:id/result?wait=25` | Read the result, waiting up to 25 seconds |
| `POST /api/sessions/:id/finish` | Release a collected or cancelled task |
| `POST /api/sessions/:id/export` | Export full JSON, notes, and PNG when available |
| `POST /api/demo` | Open Pelican Ride with `{sample:"pelican-ride"}`. An empty body object opens the legacy group |

For binary uploads, use an image `Content-Type` and optional URI-encoded `X-Asset-Name`. Identical images reuse an asset ID. `HEAD`, ETag, and conditional requests still require authorization. Host and Origin checks apply to browser requests.

## MCP

Tools include `side_input_status`, `side_input_open`, `side_input_sessions`, `side_input_activate`, `side_input_update`, `side_input_result`, `side_input_events`, `side_input_note`, `side_input_delete_note`, `side_input_export`, and `side_input_finish`. Use each tool's schema for arguments such as `session_id`, `image_path`, and `html_path`.

A drawing result includes a stroke summary, notes, and a PNG up to 1 MiB inline. Use export for larger previews and full vectors. Read and save the files before finishing. `side_input_status` leaves a stopped service stopped.
