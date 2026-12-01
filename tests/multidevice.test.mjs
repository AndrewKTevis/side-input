import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { startServer } from '../src/server.mjs';

test('a stale computer view cannot erase a newer tablet draft, while current input still submits', async t => {
  const directory = await mkdtemp(join(process.cwd(), '.test-multidevice-'));
  const app = await startServer({ port: 0, dataDir: directory, quiet: true });
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  async function request(path, token, body, method = 'POST') {
    const response = await fetch(app.url + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, value: await response.json() };
  }
  const status = await request('/api/admin/status', app.adminToken, undefined, 'GET');
  const pairing = await request('/api/pair', null, { code: status.value.pairing.code, name: 'Tablet' });
  const tablet = pairing.value.token;
  const created = await request('/api/sessions', app.adminToken, { kind: 'sketch', title: 'Two-device review', config: {} });
  const id = created.value.id;
  const data = { strokes: [{ id: 'one', tool: 'pen', color: '#123456', width: 3, points: [{ x: 30, y: 40, p: .7 }, { x: 80, y: 90, p: .8 }] }] };
  const saved = await request(`/api/sessions/${id}/draft`, tablet, { revision: 1, baseDraftVersion: 0, data }, 'PUT');
  assert.equal(saved.status, 200);
  assert.equal(saved.value.draftVersion, 1);
  const retried = await request(`/api/sessions/${id}/draft`, tablet, { revision: 1, baseDraftVersion: 0, data }, 'PUT');
  assert.equal(retried.status, 200, 'an exact retry after a lost acknowledgement is safe');
  assert.equal(retried.value.draftVersion, 1);
  const staleDraft = await request(`/api/sessions/${id}/draft`, app.adminToken, { revision: 1, baseDraftVersion: 0, data: { strokes: [] } }, 'PUT');
  assert.equal(staleDraft.status, 409);
  assert.equal(staleDraft.value.error.code, 'DRAFT_CONFLICT');
  const staleSubmit = await request(`/api/sessions/${id}/submit`, app.adminToken, { revision: 1, baseDraftVersion: 0, submissionId: 'stale-computer', data: { strokes: [] } });
  assert.equal(staleSubmit.status, 409);
  const current = await request(`/api/sessions/${id}`, app.adminToken, undefined, 'GET');
  assert.deepEqual(current.value.draft.data.strokes, data.strokes);
  const submitted = await request(`/api/sessions/${id}/submit`, app.adminToken, { revision: 1, baseDraftVersion: current.value.draftVersion, submissionId: 'current-computer', data: current.value.draft.data });
  assert.equal(submitted.status, 200);
  assert.equal(submitted.value.status, 'completed');
  assert.deepEqual(submitted.value.result.data.strokes, data.strokes);
});
