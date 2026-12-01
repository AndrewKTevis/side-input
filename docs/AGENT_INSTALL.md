# Install Side Input

Set up Side Input on the computer that will host it. You'll need Node.js 22 or later.

## Get the source

Use the repository URL supplied by the user. Reuse a local copy from the same source and version. Otherwise clone the requested version or extract its source ZIP to a directory you can keep. If no version is specified, use the latest release or the default branch. [GitHub downloads](https://docs.github.com/en/repositories/working-with-files/using-files/downloading-source-code-archives)

Run these commands from the project directory.

```sh
node bin/side-input.mjs doctor
npm test
node bin/side-input.mjs agent-config
```

`doctor` reports the port and local addresses. Use the absolute paths from `agent-config` for MCP. Regenerate them if the source or Node path changes.

## Codex

Reuse a working entry if it has the requested scope. For a new install, use the requested scope or default to the current trusted project.

- **Project**. Merge `codex.project.toml` into the target project's `.codex/config.toml`.
- **User**. Merge the same section into the user config, usually `~/.codex/config.toml`. You can also use the generated `codex.command` and `codex.args` or add `side-input` as a stdio server in desktop settings.

Keep unrelated entries. When switching to project scope, verify the project entry before removing the user entry. Reload MCP or open a new conversation and check for `side_input_open` and `side_input_result`. [Codex MCP settings](https://learn.chatgpt.com/docs/extend/mcp)

## Other local agents

For stdio MCP, register the command and arguments from `mcpServers["side-input"]`. With command access, run `node examples/experience.mjs writing` for a test task. It prints the link and QR file, then reports the submitted result. Use the [Node SDK](API.md) to create and collect your own tasks.

## Manual start

Run `start-windows.cmd` on Windows or `sh ./start-macos-linux.sh` on macOS and Linux. You can also run `node bin/side-input.mjs start`. Open the printed management address to create tasks.

Manual mode keeps data in the selected directory. Stop it with Ctrl+C or `node bin/side-input.mjs stop`. To connect MCP to that service, use `--persistent` with the same data directory and port.

## Test a task

Open a sketch with `side_input_open`. Share the link and QR code when available. Ask the user to connect the device and computer to the same local network. On the iPad, enter a pairing code if prompted, draw, and tap **Send**. Read the result by task ID and revision. Save any requested exports before finishing the task.

Use port `43127` unless the user asks for another. Reuse a compatible service and report unrelated conflicts. If the iPad can't reach the computer, check the firewall, Wi-Fi isolation, and VPN routing. For repeat use, share the computer's base URL as a Home Screen shortcut.

## Update or remove

Collect pending work before updating. Temporary mode stops after the last task is collected and finished. Stop a manual service before updating and restart it with the same options.

To uninstall, remove the Side Input entry at the chosen scope and stop the service. Keep any data the user wants to retain.

[Tested setups](VERIFICATION.md)
