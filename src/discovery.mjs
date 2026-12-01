import { randomUUID } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { hostname } from 'node:os';
import { DEFAULT_PORT, PRODUCT_ID } from './config.mjs';

const GROUP = '239.255.77.77';
const INTERVAL = 3000;
const EXPIRY = 12000;
const MAX_PEERS = 128;
const MAX_PACKET = 512;

function readAnnouncement(bytes) {
  if (bytes.length > MAX_PACKET) return null;
  let item;
  try { item = JSON.parse(bytes.toString('utf8')); } catch { return null; }
  if (item?.product !== PRODUCT_ID || item.version !== 1) return null;
  if (typeof item.id !== 'string' || !/^[a-f0-9-]{36}$/.test(item.id)) return null;
  if (typeof item.name !== 'string' || !item.name.trim() || item.name.length > 100 || /[\u0000-\u001f\u007f]/.test(item.name)) return null;
  if (!Number.isInteger(item.port) || item.port < 1 || item.port > 65535) return null;
  if (!['http', 'https'].includes(item.scheme) || typeof item.requiresCode !== 'boolean') return null;
  return item;
}

export class Discovery {
  constructor(network, pairingRequired) {
    this.network = network;
    this.pairingRequired = pairingRequired;
    this.id = randomUUID();
    this.name = hostname().replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 100) || 'Computer';
    this.peers = new Map();
    this.memberships = new Set();
  }

  start() {
    if (this.network.report().loopbackOnly) return;
    const socket = createSocket({ type: 'udp4', reuseAddr: true });
    this.socket = socket;
    socket.on('error', () => this.close());
    socket.on('message', (bytes, { address }) => {
      const item = readAnnouncement(bytes);
      if (!item || item.id === this.id || !this.network.multicastInterfaces().some(subnet => subnet.contains(address))) return;
      const key = `${item.id}@${address}`;
      this.peers.delete(key);
      this.peers.set(key, {
        id: item.id, name: item.name, url: `${item.scheme}://${address}:${item.port}`,
        requiresCode: item.requiresCode, address, seen: Date.now(),
      });
      if (this.peers.size > MAX_PEERS) this.peers.delete(this.peers.keys().next().value);
    });
    socket.bind(DEFAULT_PORT, '0.0.0.0', () => {
      if (this.socket !== socket) return;
      try { socket.setMulticastTTL(1); } catch { this.close(); return; }
      this.timer = setInterval(() => this.announce(), INTERVAL);
      this.timer.unref();
      this.announce();
    });
    socket.unref();
  }

  async announce() {
    const socket = this.socket;
    if (!socket || !this.timer || this.sending) return;
    this.sending = true;
    try {
      const now = Date.now();
      for (const [key, item] of this.peers) if (now - item.seen > EXPIRY) this.peers.delete(key);
      const addresses = new Set(this.network.multicastInterfaces().map(item => item.address));
      for (const address of this.memberships) {
        if (addresses.has(address)) continue;
        try { socket.dropMembership(GROUP, address); } catch {}
        this.memberships.delete(address);
      }
      const bytes = Buffer.from(JSON.stringify({
        product: PRODUCT_ID, version: 1, id: this.id, name: this.name,
        port: this.network.port, scheme: this.network.scheme, requiresCode: this.pairingRequired(),
      }));
      for (const address of addresses) {
        if (this.socket !== socket) return;
        if (!this.memberships.has(address)) {
          try { socket.addMembership(GROUP, address); } catch { continue; }
          this.memberships.add(address);
        }
        try {
          socket.setMulticastInterface(address);
          await new Promise(resolve => socket.send(bytes, DEFAULT_PORT, GROUP, resolve));
        } catch {}
      }
    } finally { this.sending = false; }
  }

  list(origin, address) {
    const subnets = this.network.multicastInterfaces(address);
    const now = Date.now();
    const peers = new Map();
    for (const { address: source, seen, ...item } of this.peers.values()) {
      if (now - seen <= EXPIRY && subnets.some(subnet => subnet.contains(source))) peers.set(item.id, item);
    }
    return {
      local: { id: this.id, name: this.name, url: origin, requiresCode: this.pairingRequired() || !this.network.isLocalPeer(address) },
      peers: [...peers.values()].sort((a, b) => a.name.localeCompare(b.name) || a.url.localeCompare(b.url)),
    };
  }

  close() {
    clearInterval(this.timer);
    this.timer = null;
    const socket = this.socket;
    this.socket = null;
    try { socket?.close(); } catch {}
  }
}
