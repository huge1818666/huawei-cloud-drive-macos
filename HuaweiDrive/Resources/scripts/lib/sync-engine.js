import fs from 'fs';
import path from 'path';

import * as api from './api.js';
import { CONCURRENCY, formatSize, normalizeMtimeMs, shouldIgnoreName, toRemoteName } from './runtime.js';
import { decideFileAction } from './sync-rules.js';

let dbModulePromise;

function defaultDbModule() {
  dbModulePromise = dbModulePromise || import('./db.js');
  return dbModulePromise;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isLikelyCommittedUploadError(err) {
  const message = err?.message || '';
  return message.includes('上传确认超时')
    || message.includes('上传会话已过期')
    || err?.code === 'EPIPE'
    || err?.code === 'ECONNRESET'
    || err?.code === 'ETIMEDOUT'
    || message.includes('请求超时');
}

function fileChangedSinceStat(localPath, originalStat, fsModule = fs) {
  try {
    const currentStat = fsModule.statSync(localPath);
    return !currentStat.isFile()
      || currentStat.size !== originalStat.size
      || normalizeMtimeMs(currentStat.mtimeMs) !== normalizeMtimeMs(originalStat.mtimeMs);
  } catch {
    return true;
  }
}

async function findCommittedUpload({
  apiModule,
  remoteParentId,
  hash,
  stat,
  name,
  allowNameSizeFallback = false,
  attempts = 6,
  delayBaseMs = 500,
}) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await sleep(Math.min(5000, delayBaseMs * Math.pow(2, attempt - 1)));
    const remoteFiles = await listRemoteChildren(apiModule, remoteParentId);
    const byHash = remoteFiles.find(file => file.sha256 === hash && Number(file.size || 0) === stat.size);
    if (byHash) return byHash;

    if (allowNameSizeFallback) {
      const remoteName = toRemoteName(name);
      const byNameAndSize = remoteFiles.find(file => file.fileName === remoteName && Number(file.size || 0) === stat.size);
      if (byNameAndSize) return byNameAndSize;
    }
  }

  return null;
}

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
  dbModule = null,
  fsModule = fs,
  confirmAttempts = 10,
  confirmDelayBaseMs = 1000,
}) {
  dbModule = dbModule || await defaultDbModule();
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
    if (fileChangedSinceStat(localPath, stat, fsModule)) {
      emit('upload_fail', {
        path: relPath,
        name,
        error: '文件在上传过程中发生变化，将在下次同步时重试'
      });
      return false;
    }

    const hash = await dbModule.sha256(localPath);
    const remoteId = result?.id || existing?.id || '';
    dbModule.upsertFile(localPath, remoteId, remoteParentId, name, stat.size, hash, normalizeMtimeMs(stat.mtimeMs));
    emit('upload_done', { path: relPath, name, size: stat.size, sizeStr: formatSize(stat.size), remoteId, elapsed });
  } catch (err) {
    if (err?.needsReauth) throw err;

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
      const cloudFile = await findCommittedUpload({
        apiModule,
        remoteParentId,
        hash,
        stat,
        name,
        allowNameSizeFallback: isLikelyCommittedUploadError(err) && !existing,
        attempts: confirmAttempts,
        delayBaseMs: confirmDelayBaseMs,
      });
      if (cloudFile) {
        if (fileChangedSinceStat(localPath, stat, fsModule)) {
          emit('upload_fail', {
            path: relPath,
            name,
            error: '文件在上传确认过程中发生变化，将在下次同步时重试'
          });
          return false;
        }

        dbModule.upsertFile(localPath, cloudFile.id, remoteParentId, name, stat.size, hash, normalizeMtimeMs(stat.mtimeMs));
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
        emit('upload_done', { path: relPath, name, size: stat.size, sizeStr: formatSize(stat.size), remoteId: cloudFile.id, elapsed });
        return true;
      }
    } catch (confirmErr) {
      if (confirmErr?.needsReauth) throw confirmErr;

      emit('upload_fail', {
        path: relPath,
        name,
        error: `${err.message}; 云端确认失败: ${confirmErr?.message || String(confirmErr)}`
      });
      return false;
    }

    emit('upload_fail', { path: relPath, name, error: err.message });
  }

  return false;
}

export async function syncChangedFile({
  filePath,
  runtimeConfig,
  emit,
  apiModule = api,
  dbModule = null,
  fsModule = fs,
}) {
  dbModule = dbModule || await defaultDbModule();
  if (!fsModule.existsSync(filePath)) return false;

  const stat = fsModule.statSync(filePath);
  if (!stat.isFile()) return false;

  const relativePath = path.relative(runtimeConfig.localDirAbs, filePath);
  if (stat.size === 0) {
    emit('skip', {
      path: relativePath,
      name: path.basename(filePath),
      size: 0,
      sizeStr: '0 B',
      reason: 'empty',
      detail: '空文件，跳过'
    });
    return false;
  }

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
      fsModule,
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
  dbModule = null,
  fsModule = fs,
  concurrency = CONCURRENCY,
  rootDir = runtimeConfig.localDirAbs,
}) {
  dbModule = dbModule || await defaultDbModule();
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
  if (!runtimeConfig.safeMode && path.resolve(localDir) === path.resolve(rootDir) && entries.length === 0 && remoteFiles.length > 0) {
    emit('skip', {
      path: '.',
      name: path.basename(rootDir),
      size: 0,
      sizeStr: '',
      reason: 'empty_root_protection',
      detail: '镜像删除保护：同步根目录为空，跳过云端批量删除'
    });
    return;
  }

  const remoteMap = new Map(remoteFiles.map(file => [file.fileName, file]));

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const localPath = path.join(localDir, entry.name);
    let remoteFolder = remoteMap.get(toRemoteName(entry.name));
    if (!remoteFolder || remoteFolder.mimeType !== 'application/vnd.huawei-apps.folder') {
      emit('mkdir', { path: path.relative(rootDir, localPath) || entry.name });
      remoteFolder = await apiModule.createFolder(entry.name, remoteParentId);
    }
    const dirStat = fsModule.statSync(localPath);
    dbModule.upsertFile(localPath, remoteFolder.id, remoteParentId, entry.name, 0, '', normalizeMtimeMs(dirStat.mtimeMs), true);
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
        fsModule,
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
    if (runtimeConfig.safeMode) {
      emit('skip', {
        path: relPath,
        name: remoteFile.fileName,
        size: remoteFile.size || 0,
        sizeStr: formatSize(remoteFile.size || 0),
        reason: 'safe_mode',
        detail: '安全模式：跳过云端删除'
      });
      continue;
    }

    try {
      const trackedFile = dbModule.getFileByRemoteId?.(remoteFile.id);
      if (!trackedFile || trackedFile.remote_parent !== remoteParentId) {
        emit('skip', {
          path: relPath,
          name: remoteFile.fileName,
          size: remoteFile.size || 0,
          sizeStr: formatSize(remoteFile.size || 0),
          reason: 'untracked_remote',
          detail: '镜像删除保护：云端文件未由本工具记录，跳过删除'
        });
        continue;
      }

      await apiModule.deleteFile(remoteFile.id);
      emit('skip', {
        path: relPath,
        name: remoteFile.fileName,
        size: remoteFile.size || 0,
        sizeStr: formatSize(remoteFile.size || 0),
        reason: 'deleted',
        detail: '本地已删除，云端同步删除'
      });
    } catch (err) {
      if (err?.needsReauth) throw err;

      emit('upload_fail', {
        path: relPath,
        name: remoteFile.fileName,
        error: `云端删除失败: ${err?.message || String(err)}`
      });
    }
  }
}
