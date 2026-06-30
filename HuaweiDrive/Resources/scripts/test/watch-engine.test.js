import test from 'node:test';
import assert from 'node:assert/strict';

import { buildPendingRenameEntry, createBatchScheduler, findPendingRenameMatch, isFileRenameContentMatch, shouldQueuePatchFile } from '../lib/watch-engine.js';

test('findPendingRenameMatch pairs rename candidates within the same parent directory', () => {
  const pending = new Map();
  const entry = buildPendingRenameEntry('/tmp/demo/old.txt');
  pending.set('demo::old.txt', entry);

  const match = findPendingRenameMatch(pending, '/tmp/demo', 'new.txt');
  assert.deepEqual(match, { key: 'demo::old.txt', entry });
  assert.equal(findPendingRenameMatch(pending, '/tmp/demo', 'old.txt'), null);
});

test('shouldQueuePatchFile ignores unchanged normalized mtimes', () => {
  const dbRecord = { size: 42, mtime_ms: 1000 };
  const stat = { size: 42, mtimeMs: 1000.9 };

  assert.equal(shouldQueuePatchFile({ stat, dbRecord }), false);
  assert.equal(shouldQueuePatchFile({ stat: { size: 42, mtimeMs: 1002.1 }, dbRecord }), true);
});

test('isFileRenameContentMatch only accepts same tracked file content', async () => {
  const fsModule = {
    existsSync: () => true,
    statSync: () => ({ isFile: () => true, size: 42 }),
  };
  const dbRecord = { remote_id: 'remote-1', size: 42, sha256: 'known-hash' };

  assert.equal(await isFileRenameContentMatch({
    filePath: '/tmp/demo/new.txt',
    dbRecord,
    fsModule,
    hashFile: async () => 'known-hash',
  }), true);

  assert.equal(await isFileRenameContentMatch({
    filePath: '/tmp/demo/new.txt',
    dbRecord,
    fsModule,
    hashFile: async () => 'different-hash',
  }), false);
});

test('createBatchScheduler de-duplicates queued paths before flushing', async () => {
  const batches = [];
  const scheduler = createBatchScheduler(batch => {
    batches.push(batch);
  }, 5);

  scheduler.enqueue('/tmp/a.txt');
  scheduler.enqueue('/tmp/a.txt');
  scheduler.enqueue('/tmp/b.txt');

  await new Promise(resolve => setTimeout(resolve, 20));

  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0].sort(), ['/tmp/a.txt', '/tmp/b.txt']);
});
