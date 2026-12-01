import { networkInterfaces } from 'node:os';
import { BlockList, isIP, createConnection } from 'node:net';
import { DEFAULT_PORT } from './config.mjs';

const LISTEN_HOSTS = new Set(['0.0.0.0', '127.0.0.1', '::', '::1', 'localhost']);
const VIRTUAL_INTERFACE = /(?:^lo\d*$|loopback|virtual|vmware|vbox|vethernet|hyper-v|docker|^veth|^br-|^virbr|tailscale|zerotier|wireguard|vpn|^tun\d*$|^tap\d*$|^utun\d*$|^wg\d*$)/i;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);

function peerIP(value = '') {
  return value.replace(/^::ffff:(?=\d+\.)/i, '').split('%')[0];
}

export function isLoopback(address) {
  const ip = peerIP(address);
  return ip === '::1' || isIP(ip) === 4 && ip.startsWith('127.');
}

export function validateListenHost(value = '0.0.0.0') {
  if (!LISTEN_HOSTS.has(value)) {
    throw Object.assign(new Error('Use 0.0.0.0, 127.0.0.1, ::, ::1, or localhost as the listen address. Use --allow-host to add a hostname.'), { code: 'INVALID_LISTEN_HOST' });
  }
  return value;
}

export function normalizeHost(value) {
  if (typeof value !== 'string' || !value || value.length > 253 || /[\s/\\?#@*]/.test(value)) throw new Error('Use a hostname without a scheme, port, or path.');
  const candidate = isIP(value) === 6 ? `[${value}]` : value;
  let parsed;
  try { parsed = new URL(`http://${candidate}`); } catch { throw new Error('Invalid hostname.'); }
  if (parsed.port || parsed.pathname !== '/' || parsed.username || parsed.password) throw new Error('The hostname must omit the port and path.');
  return parsed.hostname.toLowerCase().replace(/\.$/, '');
}

function ipv4Kind(address) {
  const [a, b] = address.split('.').map(Number);
  if (a === 10 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168) return 'private';
  if (a === 169 && b === 254) return 'link-local';
  if (a === 127 || a === 0) return 'loopback';
  return 'public';
}

/** Interface names are hints, not a claim that a particular route reaches the iPad. */
export function inspectInterfaces(table) {
  const found = new Map();
  for (const [name, entries] of Object.entries(table ?? {})) {
    for (const entry of entries ?? []) {
      if (!entry || !isIP(entry.address)) continue;
      const address = entry.address.toLowerCase();
      const family = isIP(address);
      const kind = family === 4 ? ipv4Kind(address) : address === '::1' ? 'loopback' : address.startsWith('fe80:') ? 'link-local' : /^(fc|fd)/.test(address) ? 'private' : 'public';
      const item = { address, interface: name, family, internal: Boolean(entry.internal) || kind === 'loopback', virtual: VIRTUAL_INTERFACE.test(name), kind, cidr: entry.cidr };
      const previous = found.get(address);
      if (!previous || previous.virtual && !item.virtual) found.set(address, item);
    }
  }
  return [...found.values()];
}

function lanSubnets(interfaces, host) {
  if (LOOPBACK_HOSTS.has(host)) return [];
  const subnets = [];
  for (const item of interfaces) {
    if (item.internal || item.virtual || item.kind === 'public' || !item.cidr || (host !== '::' && item.family !== 4)) continue;
    const [address, prefix] = item.cidr.split('/');
    const family = item.family === 4 ? 'ipv4' : 'ipv6';
    const subnet = new BlockList();
    try { subnet.addSubnet(peerIP(address), Number(prefix), family); } catch { continue; }
    subnets.push({ ...item, contains(value) {
      const peer = peerIP(value);
      return isIP(peer) === item.family && subnet.check(peer, family);
    } });
  }
  return subnets;
}

export class NetworkInfo {
  constructor({ host = '0.0.0.0', port = DEFAULT_PORT, scheme = 'http', allowedHosts = [], provider = networkInterfaces, clock = Date.now, refreshMs = 5000 } = {}) {
    this.host = validateListenHost(host);
    this.port = port;
    this.scheme = scheme;
    this.explicitHosts = [...new Set(allowedHosts.filter(Boolean).map(value => normalizeHost(value.trim())))];
    this.provider = provider;
    this.clock = clock;
    this.refreshMs = refreshMs;
    this.lastAttempt = -Infinity;
    this.observedAt = null;
    this.interfaces = [];
    this.subnets = [];
    this.error = null;
    this.refresh(true);
  }

  refresh(force = false) {
    const now = this.clock();
    if (now - this.lastAttempt < (force ? 200 : this.refreshMs)) return false;
    this.lastAttempt = now;
    const before = JSON.stringify(this.interfaces);
    try {
      this.interfaces = inspectInterfaces(this.provider());
      this.subnets = lanSubnets(this.interfaces, this.host);
      this.observedAt = new Date(now).toISOString();
      this.error = null;
    } catch (error) {
      // Keep the last successful observation during a temporary OS enumeration
      // failure, instead of dropping an already authenticated device connection.
      this.error = error.code || 'INTERFACE_LOOKUP_FAILED';
    }
    return before !== JSON.stringify(this.interfaces);
  }

  allows(value) {
    let host;
    try { host = normalizeHost(value); } catch { return false; }
    const known = () => ['localhost', '127.0.0.1', '[::1]'].includes(host) || this.explicitHosts.includes(host) || this.interfaces.some(item => normalizeHost(item.address) === host);
    this.refresh();
    if (known()) return true;
    // DHCP may change an address between periodic refreshes. Throttle forced
    // lookups so arbitrary Host headers cannot turn into a busy OS polling loop.
    this.refresh(true);
    return known();
  }

  isLocalPeer(address) {
    this.refresh();
    return isLoopback(address) || this.subnets.some(subnet => subnet.contains(address));
  }

  multicastInterfaces(peer) {
    this.refresh();
    const matching = peer === undefined || isLoopback(peer)
      ? this.subnets
      : this.subnets.filter(subnet => subnet.contains(peer));
    return this.subnets.filter(subnet => subnet.family === 4 && matching.some(item => item.interface === subnet.interface));
  }

  report(force = false) {
    this.refresh(force);
    const loopbackOnly = LOOPBACK_HOSTS.has(this.host);
    const familyAllowed = item => this.host === '::' || item.family === 4;
    const incompatibleHosts = [];
    const candidates = loopbackOnly ? [] : this.interfaces
      .filter(item => !item.internal && familyAllowed(item) && !item.address.includes('%') && (item.family === 4 && item.kind !== 'public' || item.family === 6 && item.kind === 'private'))
      .map(item => ({ ...item, source: 'interface', url: `${this.scheme}://${item.family === 6 ? `[${item.address}]` : item.address}:${this.port}`, rank: item.virtual ? 30 : item.kind === 'private' ? item.family === 6 ? 1 : 0 : 20 }));
    if (!loopbackOnly) for (const host of this.explicitHosts) {
      if (['localhost', '127.0.0.1', '[::1]'].includes(host)) continue;
      const family = isIP(host.replace(/^\[|\]$/g, ''));
      if (family === 6 && this.host !== '::') { incompatibleHosts.push(host); continue; }
      const url = `${this.scheme}://${host}:${this.port}`;
      if (!candidates.some(item => item.url === url)) candidates.push({ address: host, interface: null, family, internal: false, virtual: false, kind: 'configured', source: 'explicit', url, rank: 10 });
    }
    candidates.sort((a, b) => a.rank - b.rank || a.address.localeCompare(b.address));
    const hints = [];
    if (incompatibleHosts.length) hints.push('The service is listening on IPv4 only. Use --host :: for IPv6.');
    if (loopbackOnly) hints.push('The service listens on loopback only. Restart with the default address to connect an iPad.');
    if (this.error) hints.push('Could not list network interfaces. Check the network or configure an address with --allow-host.');
    if (!loopbackOnly && !candidates.length) hints.push('No private address found. Check Wi-Fi or Ethernet.');
    if (candidates.length && candidates.every(item => item.virtual)) hints.push('Only virtual network interfaces were found. Check Wi-Fi or Ethernet.');
    return { listenHost: this.host, port: this.port, loopbackOnly, updatedAt: this.observedAt, error: this.error, candidates: candidates.map(({ rank, ...item }) => item), urls: candidates.map(item => item.url), recommendedUrl: candidates[0]?.url ?? null, hints };
  }
}

/** Inspect a local port without sending credentials or application bytes. */
export async function probeLocalPort(port, { host = '127.0.0.1', timeout = 700 } = {}) {
  if (port === 0) return { state: 'ephemeral', port };
  return new Promise(resolve => {
    const socket = createConnection({ host, port });
    let done = false;
    const finish = state => { if (done) return; done = true; socket.destroy(); resolve({ state, port, host }); };
    socket.setTimeout(timeout);
    socket.once('connect', () => finish('reachable'));
    socket.once('timeout', () => finish('timeout'));
    socket.once('error', error => finish(error.code === 'ECONNREFUSED' ? 'closed' : error.code || 'error'));
  });
}
