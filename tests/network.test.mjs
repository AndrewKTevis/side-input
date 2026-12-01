import test from 'node:test';
import assert from 'node:assert/strict';
import { NetworkInfo, inspectInterfaces, normalizeHost, validateListenHost } from '../src/network.mjs';

const entry = (address, internal = false) => ({ address, internal, family: address.includes(':') ? 'IPv6' : 'IPv4' });

test('network suggestions prioritize physical private LAN and preserve explicit host choices', () => {
  const interfaces = {
    lo: [entry('127.0.0.1', true)],
    'vEthernet (WSL)': [entry('172.26.0.1')],
    'Wi-Fi': [entry('192.168.50.25')],
    tun0: [entry('10.8.0.2')],
    uplink: [entry('203.0.113.3')],
    Ethernet: [entry('169.254.7.2')],
  };
  const network = new NetworkInfo({ provider: () => interfaces, allowedHosts: ['my-computer.local'], port: 43127 });
  const result = network.report();
  assert.equal(result.recommendedUrl, 'http://192.168.50.25:43127');
  assert.equal(result.urls[1], 'http://my-computer.local:43127');
  assert.ok(!result.urls.some(url => url.includes('203.0.113.3') || url.includes('127.0.0.1')));
  assert.equal(inspectInterfaces(interfaces).find(item => item.address === '172.26.0.1').virtual, true);
  assert.equal(network.allows('my-computer.local'), true);
  assert.equal(network.allows('attacker.invalid'), false);
  assert.equal(new NetworkInfo({ host: '127.0.0.1', provider: () => interfaces }).report().urls.length, 0);
});

test('DHCP changes refresh host authorization without trusting arbitrary new names', () => {
  let now = 1000;
  let interfaces = { WiFi: [entry('192.168.50.25')] };
  const network = new NetworkInfo({ provider: () => interfaces, clock: () => now });
  assert.equal(network.allows('192.168.50.25'), true);
  interfaces = { WiFi: [entry('192.168.50.44')] };
  now += 250;
  assert.equal(network.allows('192.168.50.44'), true);
  assert.equal(network.allows('192.168.50.25'), false);
  assert.equal(network.allows('192.168.50.44.attacker.invalid'), false);
  assert.equal(network.report().recommendedUrl, 'http://192.168.50.44:43127');
});

test('configured hosts are exact and unsupported listen addresses fail before startup', () => {
  for (const host of ['*', 'https://tablet.local', 'tablet.local:1234', 'user@localhost', 'name/path']) assert.throws(() => normalizeHost(host));
  assert.equal(normalizeHost('[::1]'), '[::1]');
  assert.equal(normalizeHost('My-PC.LOCAL'), 'my-pc.local');
  assert.throws(() => validateListenHost('192.168.50.25'), { code: 'INVALID_LISTEN_HOST' });
  const network = new NetworkInfo({ provider: () => { throw Object.assign(new Error('blocked'), { code: 'EPERM' }); }, allowedHosts: ['my-pc.local'] });
  assert.equal(network.report().error, 'EPERM');
  assert.equal(network.allows('localhost'), true);
  assert.equal(network.allows('my-pc.local'), true);
  assert.equal(network.allows('any-other-host.local'), false);
});

test('advertised IPv6 URLs match the listener and only stable private IPv6 is discovered automatically', () => {
  const provider = () => ({ WiFi: [entry('fd12:3456::25'), entry('fe80::25'), entry('2001:db8::25')] });
  const ipv4 = new NetworkInfo({ host: '0.0.0.0', provider, allowedHosts: ['[fd12:3456::44]'] }).report();
  assert.deepEqual(ipv4.urls, []);
  assert.ok(ipv4.hints.some(hint => hint.includes('IPv4 only') && hint.includes('--host ::')));
  const dual = new NetworkInfo({ host: '::', provider, allowedHosts: ['[fd12:3456::44]'] }).report();
  assert.deepEqual(dual.urls, ['http://[fd12:3456::25]:43127', 'http://[fd12:3456::44]:43127']);
  assert.equal(dual.candidates[0].family, 6);
});

test('code-free connections and peer discovery use the subnet of a physical LAN interface', () => {
  const provider = () => ({
    'Wi-Fi': [{ ...entry('192.168.17.160'), cidr: '192.168.17.160/25' }, { ...entry('fd12:3456::25'), cidr: 'fd12:3456::25/64' }],
    Ethernet: [{ ...entry('10.8.0.10'), cidr: '10.8.0.10/24' }],
    'vEthernet (WSL)': [{ ...entry('192.168.64.1'), cidr: '192.168.64.1/24' }],
    uplink: [{ ...entry('203.0.113.3'), cidr: '203.0.113.3/24' }],
  });
  const network = new NetworkInfo({ host: '::', provider });
  for (const address of ['::1', '::ffff:127.0.0.1', '192.168.17.238', '::ffff:192.168.17.238', 'fd12:3456::44']) assert.equal(network.isLocalPeer(address), true, address);
  for (const address of ['192.168.17.119', '192.168.64.2', '203.0.113.4', 'fd12:3456:8::44']) assert.equal(network.isLocalPeer(address), false, address);
  assert.deepEqual(network.multicastInterfaces('fd12:3456::44').map(item => item.address), ['192.168.17.160']);
  assert.deepEqual(network.multicastInterfaces('192.168.64.2'), []);
  assert.ok(network.multicastInterfaces('127.0.0.1').length === 2);
});
