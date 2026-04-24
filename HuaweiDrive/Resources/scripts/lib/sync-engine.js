import fs from 'fs';
import path from 'path';

import * as api from './api.js';
import * as db from './db.js';
import { CONCURRENCY, formatSize, normalizeMtimeMs, shouldIgnoreName, toRemoteName } from './runtime.js';
import { decideFileAction } from './sync-rules.js';

export async function runWithConcurrency(tasks, limit = CONCURRENCY) {
  const results = [];
  let index = 0;

  async function worker() {
    while (index < tasks.length) {
      const currentIndex = index++;
      results[currentIndex] = await tasks[currentIndex]();
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, () => worker()));
  return results;
}

export async function listRemoteChildren(apiModule, remoteParentId) {
  const files = [];
  let cursor = '';

  do {
    const response = await apiModule.listFiles(`'${remoteParentId}' in parentFolder`, cursor);
    if (response.files) files.push(...response.files);
    cursor = response.nextCursor || '';
  } while (cursor);

  return files;
}

export { decideFileAction } from './sync-rules.js';

export async function uploadOneFile({
  localPath,
  remoteParentId,
  name,
  stat,
  existing,
  relPath,
  reason,
  emit,
  apiModule = api,
  dbModule = db,
}) {
  emit('upload_start', { path: relPath, name, size: stat.size, sizeStr: formatSize(stat.size), reason });
  const startTime = Date.now();

  try {
    const result = await apiModule.uploadFile(localPath, remoteParentId, existing?.id || null, (sent, total) => {
      const elapsed = (Date.now() - startTime) / 1000;
      const speed = elapsed > 0 ? sent / elapsed : 0;
      emit('upload_progress', {
        path: relPath,
        sent,
        total,
        percent: Math.round(sent / total * 100),
        speed: Math.round(speed),
        speedStr: formatSize(Math.round(speed)) + '/s'
      });
    });

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    const hash = await dbModule.sha256(localPath);
    const remoteId = result?.id || existing?.id || '';
    dbModule.upsertFile(localPath, remoteId, remoteParentId, name, stat.size, hash, normalizeMtimeMs(stat.mtimeMs));
    emit('upload_done', { path: relPath, name, size: stat.size, sizeStr: formatSize(stat.size), remoteId, elapsed });
  } catch (err) {
    if (err.message.includes('同目录下已有同名文件') || err.message.includes('SAME_FILENAME')) {
      const hash = await dbModule.sha256(localPath);
      dbModule.upsertFile(localPath, '', remoteParentId, name, stat.size, hash, normalizeMtimeMs(stat.mtimeMs));
      emit('skip', {
        path: relPath,
        name,
        size: stat.size,
        sizeStr: formatSize(stat.size),
        reason: 'name_conflict',
        detail: '同名文件冲突，已跳过'
      });
      return false;
    }

    try {
      const hash = await dbModule.sha256(localPath);
      const remoteFiles = await listRemoteChildren(apiModule, remoteParentId);
      const cloudFile = remoteFiles.find(file => file.sha256 === hash && file.size === stat.size);
      if (cloudFile) {
        dbModule.upsertFile(localPath, cloudFile.id, remoteParentId, name, stat.size, hash, normalizeMtimeMs(stat.mtimeMs));
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
        emit('upload_done', { path: relPath, name, size: stat.size, sizeStr: formatSize(stat.size), remoteId: cloudFile.id, elapsed });
        return true;
      }
    } catch {}

    emit('upload_fail', { path: relPath, name, error: err.message });
  }

  return false;
}

export async function syncChangedFile({
  filePath,
  runtimeConfig,
  emit,
  apiModule = api,
  dbModule = db,
  fsModule = fs,
}) {
  if (!fsModule.existsSync(filePath)) return false;

  const stat = fsModule.statSync(filePath);
  if (!stat.isFile() || stat.size === 0) return false;

  const relativePath = path.relative(runtimeConfig.localDirAbs, filePath);
  const pathParts = relativePath.split(path.sep).filter(Boolean);
  const fileName = pathParts[pathParts.length - 1];

  const rootFolder = await apiModule.findOrCreateFolder(runtimeConfig.remoteFolder);
  const remoteParent = pathParts.length > 1
    ? await apiModule.ensureFolderPath(pathParts.slice(0, -1), rootFolder.id)
    : rootFolder;

  const hash = await dbModule.sha256(filePath);
  const dbRecord = dbModule.getFile(filePath);
  const existing = await apiModule.findFileByName(remoteParent.id, fileName);
  const remoteFiles = existing ? [existing] : [];
  const decision = await decideFileAction({
    stat,
    dbRecord,
    existing,
    remoteFiles,
    getHash: async () => hash,
  });

  if (decision.type === 'upload') {
    return uploadOneFile({
      localPath: filePath,
      remoteParentId: remoteParent.id,
      name: fileName,
      stat,
      existing,
      relPath: relativePath,
      reason: decision.reason,
      emit,
      apiModule,
      dbModule,
    });
  }

  if (decision.updateDb) {
    dbModule.upsertFile(
      filePath,
      decision.remoteId || existing?.id || '',
      remoteParent.id,
      fileName,
      stat.size,
      decision.hash || hash,
      normalizeMtimeMs(stat.mtimeMs)
    );
  }

  return false;
}

export async function syncDirectory({
  localDir,
  remoteParentId,
  runtimeConfig,
  emit,
  apiModule = api,
  dbModule = db,
  fsModule = fs,
  concurrency = CONCURRENCY,
  rootDir = runtimeConfig.localDirAbs,
}) {
  let entries;
  try {
    entries = fsModule.readdirSync(localDir, { withFileTypes: true })
      .filter(entry => !shouldIgnoreName(entry.name));
  } catch (err) {
    if (err.code === 'ENOENT') {
      emit('skip', { path: path.relative(rootDir, localDir), reason: '目录不存在，跳过' });
      return;
    }
    throw err;
  }

  const remoteFiles = await listRemoteChildren(apiModule, remoteParentId);
  const remoteMap = new Map(remoteFiles.map(file => [file.fileName, file]));

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const localPath = path.join(localDir, entry.name);
    let remoteFolder = remoteMap.get(toRemoteName(entry.name));
    if (!remoteFolder || remoteFolder.mimeType !== 'application/vnd.huawei-apps.folder') {
      emit('mkdir', { path: path.relative(rootDir, localPath) || entry.name });
      remoteFolder = await apiModule.createFolder(entry.name, remoteParentId);
    }
    await syncDirectory({
      localDir: localPath,
      remoteParentId: remoteFolder.id,
      runtimeConfig,
      emit,
      apiModule,
      dbModule,
      fsModule,
      concurrency,
      rootDir,
    });
  }

  const uploadTasks = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const localPath = path.join(localDir, entry.name);
    const stat = fsModule.statSync(localPath);
    const relPath = path.relative(rootDir, localPath);
    const existing = remoteMap.get(toRemoteName(entry.name));
    const dbRecord = dbModule.getFile(localPath);
    let hash;
    const decision = await decideFileAction({
      stat,
      dbRecord,
      existing,
      remoteFiles,
      getHash: async () => {
        hash = hash || await dbModule.sha256(localPath);
        return hash;
      },
    });

    if (decision.type === 'upload') {
      uploadTasks.push(() => uploadOneFile({
        localPath,
        remoteParentId,
        name: entry.name,
        stat,
        existing,
        relPath,
        reason: decision.reason,
        emit,
        apiModule,
        dbModule,
      }));
      continue;
    }

    if (decision.updateDb) {
      dbModule.upsertFile(
        localPath,
        decision.remoteId || existing?.id || '',
        remoteParentId,
        entry.name,
        stat.size,
        decision.hash || hash,
        normalizeMtimeMs(stat.mtimeMs)
      );
    }

    emit('skip', {
      path: relPath,
      name: entry.name,
      size: stat.size,
      sizeStr: stat.size === 0 ? '0 B' : formatSize(stat.size),
      reason: decision.reason,
      detail: decision.detail,
    });
  }

  if (uploadTasks.length > 0) {
    await runWithConcurrency(uploadTasks, concurrency);
  }

  const localNames = new Set(entries.map(entry => toRemoteName(entry.name)));
  for (const remoteFile of remoteFiles) {
    if (localNames.has(remoteFile.fileName)) continue;
    const relPath = path.relative(rootDir, path.join(localDir, remoteFile.fileName));
    try {
      await apiModule.deleteFile(remoteFile.id);
      emit('skip', {
        path: relPath,
        name: remoteFile.fileName,
        size: remoteFile.size || 0,
        sizeStr: formatSize(remoteFile.size || 0),
        reason: 'deleted',
        detail: '本地已删除，云端同步删除'
      });
    } catch {}
  }
}
