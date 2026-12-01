import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { qrPng, qrSvg } from '../src/qr.mjs';

test('QR encoder produces a self-contained vector with a four-module quiet zone', () => {
  const svg = qrSvg('http://192.168.50.20:43127/#pair=123456');
  assert.match(svg, /^<svg /);
  assert.match(svg, /shape-rendering="crispEdges"/);
  assert.match(svg, /M4,4h7v1h-7z/);
  const [, size] = svg.match(/viewBox="0 0 (\d+) \d+"/);
  assert.ok(Number(size) >= 29 && Number(size) <= 185);
  assert.ok(svg.length > 1500);
  assert.doesNotMatch(svg, /<script|<image|href=/i);
});

test('QR payload is encoded as data and never interpolated into SVG markup', () => {
  const svg = qrSvg('<script>alert("<injection>")</script>');
  assert.doesNotMatch(svg, /alert|injection|script/i);
  assert.throws(() => qrSvg(''), TypeError);
  assert.throws(() => qrSvg('x'.repeat(2049)), TypeError);
  assert.throws(() => qrSvg(null), TypeError);
});

test('the chat QR is a decodable grayscale PNG with the same four-module quiet zone', () => {
  const url = 'http://192.168.1.23:43127/#session=s_example';
  const png = qrPng(url);
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const width = png.readUInt32BE(16);
  assert.equal(png.readUInt32BE(20), width);
  assert.equal(png.subarray(37, 41).toString('ascii'), 'IDAT');
  const length = png.readUInt32BE(33);
  const raw = inflateSync(png.subarray(41, length + 41));
  const [, modules] = qrSvg(url).match(/viewBox="0 0 (\d+) \d+"/);
  const scale = width / Number(modules), stride = width + 1;
  assert.ok(Number.isInteger(scale));
  assert.equal(raw.length, width * stride);
  assert.ok(raw.subarray(1, width + 1).every(pixel => pixel === 255));
  assert.equal(raw[(4 * scale) * stride + 1 + 4 * scale], 0);
  assert.equal(raw[(4 * scale) * stride + 4 * scale], 255);
});
