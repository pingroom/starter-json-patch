import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { step, exportAnalysis } from './engine.js';
import { readText } from './storage.js';
import { parseStrictJson } from './json.js';
import { mockApi, CONFIG, ROOM_CODE, id } from './mock.js';
const input = parseStrictJson(await readText(new URL('../examples/patch.json', import.meta.url), 131072));
for (const choice of ['snapshot-a', 'snapshot-b', 'unknown']) {
  const directory = await mkdtemp(join(tmpdir(), 'patch-demo-'));
  try {
    const now = () => '2026-01-01T09:00:00.000Z', api = mockApi(now);
    const options = { client: api.client, directory, input, config: CONFIG, token: 'offline-fixture-token', room: ROOM_CODE, now };
    assert.equal((await step(options)).status, 'pending');
    api.answer(id(1), choice); const result = await step(options);
    if (choice === 'unknown') { assert.equal(result.analysis, null); await assert.rejects(exportAnalysis(directory, input)); }
    else {
      const exported = await exportAnalysis(directory, input);
      assert.equal(exported.analysis.snapshotId, choice);
      assert.equal(exported.analysis.status, choice === 'snapshot-a' ? 'applied' : 'failed');
      if (choice === 'snapshot-b') assert.equal(Object.hasOwn(exported.analysis, 'document'), false);
    }
    assert.equal(api.calls.filter(call => call.method === 'POST').length, 1);
    console.log(JSON.stringify({ choice, status: result.status, analysis: result.analysis }, null, 2));
  } finally { await rm(directory, { recursive: true, force: true }); }
}
