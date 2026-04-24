import fs from 'fs';
import path from 'path';

import { normalizeMtimeMs, walkVisibleFiles as walkFiles } from './runtime.js';

export function createBatchScheduler(handler, delayMs = 3000, timerApi = { setTimeout, clearTimeout }) {
  let pending = new Set();
  let timer = null;

  const scheduleFlush = () => {
    if (timer) timerApi.clearTimeout(timer);
    timer = timerApi.setTimeout(() => {
      const batch = [...pending];
      pending.clear();
      timer = null;
      Promise.resolve(handler(batch)).catch(() => {});
    }, delayMs);
  };

  return {
    enqueue(item) {
      pending.add(item);
      scheduleFlush();
    },
    enqueueMany(items) {
      for (const item of items) pending.add(item);
      if (pending.size > 0) scheduleFlush();
    },
    cancel() {
      if (timer) timerApi.clearTimeout(timer);
      timer = null;
      pending.clear();
    },
  };
}

export function buildPendingRenameEntry(targetPath) {
  return {
    oldPath: targetPath,
    oldName: path.basename(targetPath),
    parentDir: path.dirname(targetPath),
  };
}

export function findPendingRenameMatch(pendingDeletes, parentDir, newName) {
  for (const [key, entry] of pendingDeletes) {
    if (entry.parentDir === parentDir && entry.oldName !== newName) {
      return { key, entry };
    }
  }
  return null;
}

export function shouldQueuePatchFile({ stat, dbRecord }) {
  if (!stat || stat.size === 0) return false;
  if (!dbRecord) return true;
  return dbRecord.size !== stat.size || normalizeMtimeMs(dbRecord.mtime_ms) !== normalizeMtimeMs(stat.mtimeMs);
}

export function walkVisibleFiles(dir, fsModule = fs) {
  return walkFiles(dir, fsModule);
}
