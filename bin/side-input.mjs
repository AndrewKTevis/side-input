#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PORT, allowedHostsFromEnv, readConfig, PRODUCT_ID, PRODUCT_NAME, resolveDataDir, SAME_NETWORK_HINT, VERSION } from '../src/config.mjs';
import { CLI_PATH, SideInputClient, discoverServer, ensureServer, withStartupLock } from '../src/client.mjs';
import { runMcp } from '../src/mcp.mjs';
import { NetworkInfo, probeLocalPort, validateListenHost } from '../src/network.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const HELP = `${PRODUCT_NAME} ${VERSION}

Commands
  start [--background]     Start the service
  stop                     Stop the service
  status                   Show service status
  doctor                   Check Node, storage, and the connection address
  demo                     Open demo tasks
  mcp                      Run the stdio MCP server
  agent-config             Print MCP settings
  help                     Show this help

Options
  --data-dir PATH          Data directory (or SIDE_INPUT_DATA_DIR)
  --persistent             Keep MCP or demo data
  --temporary              Use a temporary data directory
  --host ADDRESS           Listen address (default 0.0.0.0)
  --port NUMBER            Port (default ${DEFAULT_PORT}, or PORT)
  --tls-cert PATH          HTTPS certificate (requires --tls-key)
  --tls-key PATH           HTTPS private key
  --allow-host HOST        Allow another hostname
  --json                   Print JSON
`;

function parseArgs(argv) {
  const options = {};
  let command = 'start';
  let hasCommand = false;
  const boolean = new Set(['background', 'quiet', 'json', 'help', 'version', 'temporary', 'persistent']);
  const valued = new Set(['data-dir', 'host', 'port', 'tls-cert', 'tls-key', 'allow-host']);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      if (hasCommand) throw new Error(`Unexpected argument ${arg}`);
      command = arg; hasCommand = true; continue;
    }
    const split = arg.indexOf('=');
    const key = arg.slice(2, split === -1 ? undefined : split);
    if (boolean.has(key)) {
      if (split !== -1) throw new Error(`--${key} does not take a value.`);
      options[key] = true; continue;
    }
    if (!valued.has(key)) throw new Error(`Unknown option --${key}`);
    const value = split === -1 ? argv[++i] : arg.slice(split + 1);
    if (!value || value.startsWith('--')) throw new Error(`--${key} requires a value.`);
    if (key === 'allow-host') (options.allowedHosts ??= []).push(value);
    else options[key] = value;
  }
  const rawPort = options.port ?? process.env.PORT ?? DEFAULT_PORT;
  if (!/^\d+$/.test(String(rawPort)) || +rawPort < 0 || +rawPort > 65535) throw new Error('Use a port number from 0 to 65535.');
  const out = {
    ...options,
    port: Number(rawPort),
    host: options.host ?? '0.0.0.0',
    dataDir: resolveDataDir(options['data-dir']),
    tlsCert: options['tls-cert'], tlsKey: options['tls-key'],
  };
  if (Boolean(out.tlsCert) !== Boolean(out.tlsKey)) throw new Error('Set both --tls-cert and --tls-key for HTTPS.');
  validateListenHost(out.host);
  if (out.help) command = 'help';
  if (out.version) command = 'version';
  return { command, options: out };
}

const print = data => process.stdout.write(`${typeof data === 'string' ? data : JSON.stringify(data, null, 2)}\n`);

async function showStatus(connection, options = {}) {
  const client = new SideInputClient({ url: connection.url, token: connection.token, dataDir: connection.dataDir });
  const status = await client.status();
  if (options.json) {
    // Deliberately omit the admin key and fragment link from machine-readable status.
    print({ running: true, ...status }); return;
  }
  print([
    `Side Input ${VERSION}`, '',
    'Management (computer only)', `${connection.url}/#admin=${connection.token}`, '',
    'Open on your device',
    ...(status.pairingUrls.length ? status.pairingUrls : ['No local network address found.']),
    ...(status.pairing.required === false ? [] : [`Pairing code ${status.pairing.code}`]),
    SAME_NETWORK_HINT, '',
    `Data directory  ${connection.dataDir}`,
    ...(status.network?.hints ?? []),
  ].join('\n'));
}

async function serve(options) {
  const { startServer } = await import('../src/server.mjs');
  const result = await startServer(options);
  if (!options.quiet) await showStatus({ url: result.url, dataDir: result.dataDir, token: result.adminToken }, options);
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await result.close();
  };
  process.once('SIGINT', () => { shutdown().catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }); });
  process.once('SIGTERM', () => { shutdown().catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }); });
  return result;
}

async function main() {
  const { command, options } = parseArgs(process.argv.slice(2));
  if (+process.versions.node.split('.')[0] < 22) throw new Error('Side Input requires Node.js 22 or later.');
  if (command === 'help') { print(HELP); return; }
  if (command === 'version') { print(VERSION); return; }
  if (command === 'mcp') {
    const server = runMcp({ client: new SideInputClient({ ...options, temporary: !options.persistent }) });
    process.once('SIGTERM', server.close);
    process.once('SIGINT', server.close);
    await server.finished; return;
  }
  if (command === 'serve') { await serve(options); return; }
  if (command === 'start') {
    if (options.background || options.temporary) { await showStatus(await ensureServer(options), options); return; }
    await withStartupLock(options.dataDir, async () => {
      const existing = await discoverServer(options);
      if (existing) { await showStatus(existing, options); return; }
      await serve(options);
    });
    return;
  }
  if (command === 'status') {
    const existing = await discoverServer(options) ?? await discoverServer({ ...options, temporary: true });
    if (!existing) { print(options.json ? { running: false, dataDir: options.dataDir } : 'Side Input is stopped.'); return; }
    await showStatus(existing, options); return;
  }
  if (command === 'stop') {
    const existing = await discoverServer(options) ?? await discoverServer({ ...options, temporary: true });
    if (!existing) { print(options.json ? { stopped: true, wasRunning: false } : 'Side Input is stopped.'); return; }
    const client = new SideInputClient({ url: existing.url, token: existing.token, dataDir: existing.dataDir });
    await client.request('/api/admin/shutdown', { method: 'POST', body: {} });
    print(options.json ? { stopped: true, wasRunning: true } : 'Shutdown requested.'); return;
  }
  if (command === 'doctor') {
    const config = await readConfig(options.dataDir);
    const writable = await fs.access(options.dataDir, fs.constants.R_OK | fs.constants.W_OK)
      .then(() => true, error => error.code === 'ENOENT' ? null : false);
    const connection = await discoverServer(options) ?? await discoverServer({ ...options, temporary: true });
    const network = connection?.status.network ?? new NetworkInfo({ host: options.host, port: options.port, scheme: options.tlsCert ? 'https' : 'http', allowedHosts: [...(options.allowedHosts ?? []), ...allowedHostsFromEnv()] }).report();
    const port = connection ? { state: PRODUCT_ID, port: connection.runtime?.port ?? options.port } : await probeLocalPort(options.port, { host: ['::', '::1'].includes(options.host) ? '::1' : '127.0.0.1' });
    print({
      name: PRODUCT_NAME, version: VERSION, node: process.versions.node, nodeExecutable: process.execPath,
      platform: `${os.platform()} ${os.arch()}`, project: ROOT, dataDir: options.dataDir,
      writable, credentialsPresent: Boolean(config?.adminToken), running: Boolean(connection),
      url: connection?.url ?? null,
      network, port,
      hints: [...(network.hints ?? []), ...(connection ? [] : [port.state === 'reachable' ? 'The port is in use. Reuse the existing service or choose another port.' : 'Opening a task starts the service.'])],
    }); return;
  }
  if (command === 'agent-config') {
    const entry = { command: process.execPath, args: [CLI_PATH, 'mcp', '--data-dir', options.dataDir, '--port', String(options.port)] };
    if (options.persistent) entry.args.push('--persistent');
    if (options.host !== '0.0.0.0') entry.args.push('--host', options.host);
    if (options.tlsCert) entry.args.push('--tls-cert', path.resolve(options.tlsCert), '--tls-key', path.resolve(options.tlsKey));
    for (const host of options.allowedHosts ?? []) entry.args.push('--allow-host', host);
    const projectToml = `[mcp_servers.${PRODUCT_ID}]\ncommand = ${JSON.stringify(entry.command)}\nargs = ${JSON.stringify(entry.args)}\n`;
    print({
      mcpServers: { [PRODUCT_ID]: entry },
      codex: {
        command: 'codex', args: ['mcp', 'add', PRODUCT_ID, '--', entry.command, ...entry.args],
        project: { path: '.codex/config.toml', toml: projectToml },
      },
      instructions: 'For a trusted Codex project, merge codex.project.toml into the file at codex.project.path in that project. For user-wide access, merge the same section into the Codex user config, add mcpServers["side-input"] in desktop settings, or run codex.command with codex.args if the CLI is installed. Preserve unrelated entries. Reload the host after updating the configuration.',
    }); return;
  }
  if (command === 'demo') {
    const client = new SideInputClient({ ...options, temporary: !options.persistent });
    print(await client.demo()); return;
  }
  throw new Error(`Unknown command ${command}. Run side-input help.`);
}

main().catch(error => {
  process.stderr.write(`Side Input: ${error.message}\n`);
  process.exitCode = 1;
});
