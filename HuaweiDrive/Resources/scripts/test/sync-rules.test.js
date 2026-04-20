import test from 'node:test';
import assert from 'node:assert/strict';

import { decideFileAction } from '../lib/sync-rules.js';

test('decideFileAction skips duplicate uploads when remote content already exists', async () => {
  const decision = await decideFileAction({
    stat: { size: 128, mtimeMs: 1000 },
    dbRecord: null,
    existing: null,
    remoteFiles: [{ id: 'remote-1', size: 128, sha256: 'abc' }],
    getHash: async () => 'abc',
  });

  assert.equal(decision.type, 'skip');
  assert.equal(decision.reason, 'sha256_match');
  assert.equal(decision.remoteId, 'remote-1');
  assert.equal(decision.updateDb, true);
});

test('decideFileAction reuses cloud-current file when content hash matches', async () => {
  const decision = await decideFileAction({
    stat: { size: 256, mtimeMs: 3005 },
    dbRecord: { size: 128, mtime_ms: 1000, sha256: 'old-hash' },
    existing: { id: 'remote-2', size: 256, sha256: 'new-hash' },
    remoteFiles: [],
    getHash: async () => 'new-hash',
  });

  assert.equal(decision.type, 'skip');
  assert.equal(decision.reason, 'cloud_current');
  assert.equal(decision.remoteId, 'remote-2');
});

test('decideFileAction uploads when existing remote content differs', async () => {
  const decision = await decideFileAction({
    stat: { size: 512, mtimeMs: 2000 },
    dbRecord: null,
    existing: { id: 'remote-3', size: 512, sha256: 'remote-hash' },
    remoteFiles: [],
    getHash: async () => 'local-hash',
  });

  assert.equal(decision.type, 'upload');
  assert.equal(decision.reason, 'diff');
});
