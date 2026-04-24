#!/usr/bin/env node
// hw-drive - 华为云盘工具
// 用法:
//   node hw-drive.js auth          首次授权
//   node hw-drive.js watch         监听桌面，自动上传
//   node hw-drive.js sync          手动触发一次上传同步
//   node hw-drive.js ls [路径]     列出云盘文件
//   node hw-drive.js pull <文件>   下载指定文件到桌面
//   node hw-drive.js info          显示云盘信息

import fs from 'fs';
import path from 'path';
import readline from 'readline';

import * as api from './lib/api.js';
import * as db from './lib/db.js';
import { CONCURRENCY, PATCH_INTERVAL, formatSize, getRuntimeConfig, loadConfig, saveConfig, shouldIgnoreName } from './lib/runtime.js';
import { syncChangedFile, syncDirectory } from './lib/sync-engine.js';
import { buildPendingRenameEntry, createBatchScheduler, findPendingRenameMatch, shouldQueuePatchFile, walkVisibleFiles } from './lib/watch-engine.js';

const cmd = process.argv[2];

async function main() {
  if (!cmd || !['auth', 'watch', 'sync', 'ls', 'pull', 'info', 'config'].includes(cmd)) {
    console.log(`华为云盘工具
用法:
  node hw-drive.js auth          首次授权
  node hw-drive.js watch         监听目录，自动上传变化
  node hw-drive.js sync          手动同步一次（上传新文件）
  node hw-drive.js ls [路径]     列出云盘文件
  node hw-drive.js pull <文件名>  下载云盘文件到本地
  node hw-drive.js info          显示云盘容量信息
  node hw-drive.js config        显示当前配置
  node hw-drive.js config --local <目录> --remote <名称>  修改配置`);
    return;
  }

  if (cmd === 'config') return doConfig();
  if (cmd === 'auth') return doAuth();

  db.initDB();
  const ok = await api.ensureAuth();
  if (!ok) {
    console.log('未授权，请先运行: node hw-drive.js auth');
    process.exit(1);
  }

  switch (cmd) {
    case 'watch':
      return doWatch();
    case 'sync':
      return doSync();
    case 'ls':
      return doLs(process.argv[3]);
    case 'pull':
      return doPull(process.argv.slice(3).join(' '));
    case 'info':
      return doInfo();
  }
}

async function doAuth() {
  const url = api.getAuthorizeUrl();
  console.log('请在浏览器中打开以下链接完成授权：');
  console.log(url);

  try {
    const { exec } = await import('child_process');
    exec(`open "${url}"`);
  } catch {}

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise(resolve => rl.question('\n授权后，粘贴跳转后的完整 URL：', resolve));
  rl.close();

  const code = new URL(answer.replace('#', '?')).searchParams.get('code');
  if (!code) {
    console.log('未找到授权码');
    process.exit(1);
  }

  await api.exchangeCode(code);
  console.log('✅ 授权成功！');
}

function doConfig() {
  const args = process.argv.slice(3);
  if (args.length === 0) {
    const runtimeConfig = getRuntimeConfig();
    console.log(`当前配置:
  本地目录: ${runtimeConfig.localDir}  →  ${runtimeConfig.localDirAbs}
  云盘目录: ${runtimeConfig.remoteFolder}`);
    return;
  }

  const current = loadConfig();
  for (let i = 0; i < args.length; i++) {
    if ((args[i] === '--local' || args[i] === '-l') && args[i + 1]) current.localDir = args[++i];
    if ((args[i] === '--remote' || args[i] === '-r') && args[i + 1]) current.remoteFolder = args[++i];
  }

  const saved = saveConfig(current);
  const runtimeConfig = getRuntimeConfig();
  console.log(`配置已更新:
  本地目录: ${saved.localDir}  →  ${runtimeConfig.localDirAbs}
  云盘目录: ${saved.remoteFolder}`);
}

async function doInfo() {
  const info = await api.about();
  const used = (info.storageQuota.usedSpace / 1024 / 1024 / 1024).toFixed(2);
  const total = (info.storageQuota.userCapacity / 1024 / 1024 / 1024).toFixed(1);
  console.log(`用户: ${info.user.displayName}`);
  console.log(`容量: ${used} GB / ${total} GB`);
  console.log(`最大上传: ${(info.maxFileUploadSize / 1024 / 1024 / 1024).toFixed(1)} GB`);
}

async function doLs(subPath) {
  const runtimeConfig = getRuntimeConfig();
  const rootFolder = await api.findOrCreateFolder(runtimeConfig.remoteFolder);
  let targetFolder = rootFolder;

  if (subPath) {
    const resolved = await api.resolveFolderPath(subPath.split('/').filter(Boolean), rootFolder.id);
    if (!resolved) {
      console.log(`找不到目录: ${subPath}`);
      return;
    }
    targetFolder = resolved;
  }

  const res = await api.listFiles(`'${targetFolder.id}' in parentFolder`);
  if (!res.files || res.files.length === 0) {
    console.log('（空）');
    return;
  }

  const sorted = res.files.sort((a, b) => {
    const aDir = a.mimeType === 'application/vnd.huawei-apps.folder' ? 0 : 1;
    const bDir = b.mimeType === 'application/vnd.huawei-apps.folder' ? 0 : 1;
    return aDir - bDir || a.fileName.localeCompare(b.fileName);
  });

  for (const file of sorted) {
    const isDir = file.mimeType === 'application/vnd.huawei-apps.folder';
    const size = isDir ? '     <DIR>' : String(file.size || 0).padStart(10);
    const time = file.editedTime ? file.editedTime.slice(0, 16).replace('T', ' ') : '';
    console.log(`${time}  ${size}  ${file.fileName}${isDir ? '/' : ''}`);
  }
}

async function doPull(fileName) {
  if (!fileName) {
    console.log('用法: node hw-drive.js pull <文件名>');
    return;
  }

  const runtimeConfig = getRuntimeConfig();
  const rootFolder = await api.findOrCreateFolder(runtimeConfig.remoteFolder);
  const parts = fileName.split('/').filter(Boolean);
  const parentFolder = parts.length > 1
    ? await api.resolveFolderPath(parts.slice(0, -1), rootFolder.id)
    : rootFolder;

  if (!parentFolder) {
    console.log(`找不到目录: ${parts.slice(0, -1).join('/')}`);
    return;
  }

  const targetName = parts[parts.length - 1];
  const remoteFile = await api.findFileByName(parentFolder.id, targetName);
  if (!remoteFile) {
    console.log(`找不到文件: ${targetName}`);
    return;
  }

  const destPath = path.join(runtimeConfig.localDirAbs, fileName);
  emit('download_start', { path: fileName, name: targetName, size: remoteFile.size, sizeStr: formatSize(remoteFile.size) });
  const startTime = Date.now();
  await api.downloadFile(remoteFile.id, destPath, (received, total) => {
    const elapsed = (Date.now() - startTime) / 1000;
    const speed = elapsed > 0 ? received / elapsed : 0;
    emit('download_progress', {
      path: fileName,
      received,
      total,
      percent: Math.round(received / total * 100),
      speed: Math.round(speed),
      speedStr: formatSize(Math.round(speed)) + '/s'
    });
  });
  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  emit('download_done', { path: fileName, name: targetName, size: remoteFile.size, sizeStr: formatSize(remoteFile.size), elapsed });
}

async function doSync() {
  const runtimeConfig = getRuntimeConfig();
  emit('sync_start', {});
  const folder = await api.findOrCreateFolder(runtimeConfig.remoteFolder);
  await syncDirectory({
    localDir: runtimeConfig.localDirAbs,
    remoteParentId: folder.id,
    runtimeConfig,
    emit,
    apiModule: api,
    dbModule: db,
    fsModule: fs,
    concurrency: CONCURRENCY,
  });
  emit('sync_done', {});
}

async function doWatch() {
  await doSync();

  let runtimeConfig = getRuntimeConfig();
  emit('watch_start', {});

  const { default: chokidar } = await import('chokidar');
  const watcher = chokidar.watch(runtimeConfig.localDirAbs, {
    ignored: targetPath => shouldIgnoreName(path.basename(targetPath)),
    persistent: true,
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 2000, pollInterval: 500 }
  });

  const batchScheduler = createBatchScheduler(async batch => {
    for (const filePath of batch) {
      await syncChangedFile({
        filePath,
        runtimeConfig,
        emit,
        apiModule: api,
        dbModule: db,
        fsModule: fs,
      });
    }
  });

  const pendingFileDeletes = new Map();
  const pendingDirDeletes = new Map();
  let patchRunning = false;
  let closed = false;

  const clearTrackedTimers = () => {
    for (const entry of pendingFileDeletes.values()) {
      clearTimeout(entry.timer);
    }
    pendingFileDeletes.clear();

    for (const entry of pendingDirDeletes.values()) {
      clearTimeout(entry.timer);
    }
    pendingDirDeletes.clear();
  };

  const closeWatch = async (emitStop = true) => {
    if (closed) return;
    closed = true;
    clearInterval(patchIntervalId);
    process.off('SIGINT', onSigint);
    batchScheduler.cancel();
    clearTrackedTimers();
    await watcher.close();
    if (emitStop) emit('watch_stop', {});
  };

  const restartWatchIfConfigChanged = async () => {
    const freshConfig = getRuntimeConfig();
    if (freshConfig.localDirAbs === runtimeConfig.localDirAbs) {
      runtimeConfig = freshConfig;
      return false;
    }

    if (!fs.existsSync(freshConfig.localDirAbs)) {
      return false;
    }

    emit('skip', {
      path: '',
      name: `同步目录已变更: ${runtimeConfig.localDirAbs} → ${freshConfig.localDirAbs}`,
      size: 0,
      sizeStr: '',
      reason: 'config_change',
      detail: '正在重启watch...'
    });
    await closeWatch();
    return doWatch().then(() => true);
  };

  watcher.on('add', filePath => {
    const match = findPendingRenameMatch(pendingFileDeletes, path.dirname(filePath), path.basename(filePath));
    if (!match) {
      batchScheduler.enqueue(filePath);
      return;
    }

    clearTimeout(match.entry.timer);
    pendingFileDeletes.delete(match.key);
    void (async () => {
      try {
        const dbRecord = db.getFile(match.entry.oldPath);
        if (dbRecord?.remote_id) {
          await api.renameFile(dbRecord.remote_id, path.basename(filePath));
          db.removeFile(match.entry.oldPath);
          const stat = fs.existsSync(filePath) ? fs.statSync(filePath) : { mtimeMs: Date.now() };
          db.upsertFile(filePath, dbRecord.remote_id, dbRecord.remote_parent, path.basename(filePath), dbRecord.size, dbRecord.sha256, stat.mtimeMs);
          emit('skip', {
            path: path.relative(runtimeConfig.localDirAbs, filePath),
            name: path.basename(filePath),
            size: 0,
            sizeStr: '',
            reason: 'renamed',
            detail: `重命名: ${path.basename(match.entry.oldPath)} → ${path.basename(filePath)}`
          });
          return;
        }
      } catch {}
      batchScheduler.enqueue(filePath);
    })();
  });

  watcher.on('change', filePath => {
    batchScheduler.enqueue(filePath);
  });

  watcher.on('unlinkDir', dirPath => {
    if (dirPath === runtimeConfig.localDirAbs) return;

    const relativePath = path.relative(runtimeConfig.localDirAbs, dirPath);
    const oldName = path.basename(dirPath);
    const pendingKey = path.dirname(dirPath) + '::' + oldName;
    const entry = {
      oldName,
      oldRel: relativePath,
      parentDir: path.dirname(dirPath),
    };
    pendingDirDeletes.set(pendingKey, entry);
    entry.timer = setTimeout(async () => {
      pendingDirDeletes.delete(pendingKey);
      try {
        const rootFolder = await api.findOrCreateFolder(runtimeConfig.remoteFolder);
        const parts = relativePath.split(path.sep).filter(Boolean);
        const parentFolder = parts.length > 1
          ? await api.resolveFolderPath(parts.slice(0, -1), rootFolder.id)
          : rootFolder;
        if (!parentFolder) return;
        const remoteDir = await api.findFolderByName(parentFolder.id, oldName);
        if (remoteDir) {
          await api.deleteFile(remoteDir.id);
          emit('skip', { path: relativePath, name: oldName, size: 0, sizeStr: '', reason: 'deleted', detail: '已从云端删除' });
        }
      } catch {}
    }, 2000);
  });

  watcher.on('addDir', dirPath => {
    if (dirPath === runtimeConfig.localDirAbs) return;

    const relativePath = path.relative(runtimeConfig.localDirAbs, dirPath);
    const parentDir = path.dirname(dirPath);
    const newName = path.basename(dirPath);
    const match = findPendingRenameMatch(pendingDirDeletes, parentDir, newName);

    void (async () => {
      try {
        if (match) {
          clearTimeout(match.entry.timer);
          pendingDirDeletes.delete(match.key);

          try {
            const rootFolder = await api.findOrCreateFolder(runtimeConfig.remoteFolder);
            const parentParts = match.entry.oldRel.split(path.sep).filter(Boolean).slice(0, -1);
            const parentFolder = parentParts.length > 0
              ? await api.resolveFolderPath(parentParts, rootFolder.id)
              : rootFolder;
            const oldDir = parentFolder ? await api.findFolderByName(parentFolder.id, match.entry.oldName) : null;
            if (oldDir) {
              await api.renameFile(oldDir.id, newName);
              emit('skip', {
                path: relativePath,
                name: newName,
                size: 0,
                sizeStr: '',
                reason: 'renamed',
                detail: `重命名: ${match.entry.oldName} → ${newName}`
              });
              return;
            }
          } catch {}
        }

        const rootFolder = await api.findOrCreateFolder(runtimeConfig.remoteFolder);
        await api.ensureFolderPath(relativePath.split(path.sep).filter(Boolean), rootFolder.id);
        emit('mkdir', { path: relativePath });
      } catch {}
    })();
  });

  watcher.on('unlink', filePath => {
    const entry = buildPendingRenameEntry(filePath);
    const pendingKey = entry.parentDir + '::' + entry.oldName;
    pendingFileDeletes.set(pendingKey, entry);
    entry.timer = setTimeout(async () => {
      pendingFileDeletes.delete(pendingKey);
      const relativePath = path.relative(runtimeConfig.localDirAbs, filePath);
      const parts = relativePath.split(path.sep).filter(Boolean);
      try {
        const rootFolder = await api.findOrCreateFolder(runtimeConfig.remoteFolder);
        const parentFolder = parts.length > 1
          ? await api.resolveFolderPath(parts.slice(0, -1), rootFolder.id)
          : rootFolder;
        if (!parentFolder) {
          db.removeFile(filePath);
          return;
        }
        const remoteFile = await api.findFileByName(parentFolder.id, entry.oldName);
        if (remoteFile) {
          await api.deleteFile(remoteFile.id);
          emit('skip', { path: relativePath, name: entry.oldName, size: 0, sizeStr: '', reason: 'deleted', detail: '已从云端删除' });
        }
      } catch {}
      db.removeFile(filePath);
    }, 1500);
  });

  const patchScan = async () => {
    if (patchRunning || closed) return;
    patchRunning = true;
    try {
      const restarted = await restartWatchIfConfigChanged();
      if (restarted) return;

      const allFiles = walkVisibleFiles(runtimeConfig.localDirAbs, fs);
      const changedFiles = [];
      for (const filePath of allFiles) {
        const stat = fs.statSync(filePath);
        if (shouldQueuePatchFile({ stat, dbRecord: db.getFile(filePath) })) {
          changedFiles.push(filePath);
        }
      }

      if (changedFiles.length > 0) {
        emit('skip', {
          path: '',
          name: `补扫发现 ${changedFiles.length} 个变化`,
          size: 0,
          sizeStr: '',
          reason: 'patch_scan',
          detail: '定时补扫'
        });
        batchScheduler.enqueueMany(changedFiles);
      }
    } catch {} finally {
      patchRunning = false;
    }
  };

  const patchIntervalId = setInterval(patchScan, PATCH_INTERVAL);
  const onSigint = async () => {
    await closeWatch();
    process.exit(0);
  };
  process.on('SIGINT', onSigint);
}

function emit(type, data) {
  console.log(JSON.stringify({ type, ...data, ts: Date.now() }));
}

main().catch(err => {
  emit('upload_fail', { path: '', name: '', error: '进程崩溃: ' + (err.stack || err.message) });
  console.error(err);
  process.exit(1);
});
