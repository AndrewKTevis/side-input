# Side Input

Side Input is a local browser workspace for touch and pen input. Keep it usable with Node.js 22 or later, browser JavaScript, and no build step or npm runtime dependencies.

## Work with users

- For installation, follow [the install guide](docs/AGENT_INSTALL.md). Run the local steps for the user. Honor their project or user scope and preserve other agent settings.
- Use default port `43127` unless the user requests another. Reuse a compatible service. Report a port conflict and share the computer's base URL for Home Screen shortcuts.
- Prefer the built-in task types before writing custom HTML. Use [the examples](examples/README.md) as starting points. Users can change task content, controls, and source.
- Keep a stable `owner` for the originating conversation and track each task ID and revision. Use `side_input_activate` to offer the same open task again. Use a new task for a new review. Preserve drafts.
- Read the submitted result in the originating conversation. Use the preview and notes by default. Export full vectors when needed. Save requested files before ending the task.
- Keep pointer rendering and continuous control loops in browser or Node code. Send semantic events and results to the agent.

## Change the project

- Use Side Input in prose, `side-input` for the package and CLI, `side_input_*` for MCP tools, `SideInputClient` for Node, and `window.SideInput` in custom pages. Preserve compatibility identifiers where existing clients or drafts use them.
- Use English for technical documentation, source comments, and base UI copy. Keep the English README as the main entry, with links to the Chinese and German translations at the top. Keep Chinese UI strings in the locale table. Preserve task content from the sender. Use short visible labels and natural titles.
- Custom pages run in an opaque sandbox. Read [the custom page guide](docs/CUSTOM_APPS.md) before writing one. Bundle local assets and return structured JSON through the bridge.
- Persist writes before acknowledging them. Reuse stable IDs and payloads on retries. Changing the background or coordinate system requires a new revision. Keep drafts and the iframe during live state updates.
- Run `npm test` and `npm run check`. Update [the API docs](docs/API.md) for protocol changes. Recheck the affected path in a browser, including send and result retrieval. Use a real iPad and pen to verify pressure, latency, and palm rejection.
- Keep data, tokens, certificates, logs, and exports out of releases.
