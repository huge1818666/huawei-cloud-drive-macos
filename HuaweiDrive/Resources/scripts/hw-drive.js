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
import { buildPendingRenameEntry, createBatchScheduler, findPendingRenameMatch, isFileRenameContentMatch, shouldQueuePatchFile, walkVisibleFiles } from './lib/watch-engine.js';

const cmd = process.argv[2];
const TOKEN_KEEP_ALIVE_INTERVAL = 30 * 60 * 1000;

let authExpiredEmitted = false;

function errorMessage(err) {
  return err?.message || String(err);
}

function isReauthError(err) {
  return api.isReauthRequiredError?.(err) || Boolean(err?.needsReauth);
}

function emitAuthExpired(err) {
  if (authExpiredEmitted) return;
  authExpiredEmitted = true;
  emit('auth_expired', { error: errorMessage(err) || '登录已失效，请重新授权' });
}

async function main() {
  if (!cmd || !['auth', 'auth-url', 'exchange', 'watch', 'sync', 'ls', 'pull', 'info', 'config'].includes(cmd)) {
    console.log(`华为云盘工具
用法:
  node hw-drive.js auth          首次授权
  node hw-drive.js auth-url      输出授权链接
  node hw-drive.js exchange <code>  使用授权码换取 token
	  node hw-drive.js watch         监听目录，自动上传变化
	  node hw-drive.js sync          手动同步一次（上传新文件）
	  node hw-drive.js ls [路径]     列出云盘文件
	  node hw-drive.js pull <文件名>  下载云盘文件到本地
	  node hw-drive.js info          显示云盘容量信息
	  node hw-drive.js config        显示当前配置
	  node hw-drive.js config --local <目录> --remote <名称>  修改第一组同步目录
	  node hw-drive.js config --add-root <本地目录> <云盘目录>  添加同步目录
	  node hw-drive.js config --remove-root <序号>  删除同步目录`);
    return;
  }

  if (cmd === 'config') return doConfig();
  if (cmd === 'auth') return doAuth();
  if (cmd === 'auth-url') return doAuthURL();
  if (cmd === 'exchange') return doExchange(process.argv[3]);

  db.initDB();
  const ok = await api.ensureAuth();
  if (!ok) {
    emitAuthExpired(new api.ReauthRequiredError('未授权，请先重新授权'));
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

function doAuthURL() {
  console.log(api.getAuthorizeUrl());
}

async function doExchange(code) {
  if (!code) {
    console.log('用法: node hw-drive.js exchange <code>');
    process.exit(1);
  }

  await api.exchangeCode(code);
  console.log('授权成功');
}

async function doAuth() {
  const url = api.getAuthorizeUrl();
  console.log('请在浏览器中打开以下链接完成授权：');
  console.log(url);

  try {
    const { exec } = await import('child_process');
    exec(`open "${url}"`);
  } catch (err) {
    console.error('无法自动打开浏览器:', err?.message || String(err));
  }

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
    printConfig('当前配置', getRuntimeConfig());
    return;
  }

  const current = loadConfig();
  const roots = current.syncRoots.map(root => ({ ...root }));
  for (let i = 0; i < args.length; i++) {
    if ((args[i] === '--local' || args[i] === '-l') && args[i + 1]) {
      roots[0].localDir = args[++i];
    }
    if ((args[i] === '--remote' || args[i] === '-r') && args[i + 1]) {
      roots[0].remoteFolder = args[++i];
    }
    if (args[i] === '--add-root') {
      const localDir = args[++i];
      const remoteFolder = args[++i];
      if (!localDir || !remoteFolder) {
        console.log('用法: node hw-drive.js config --add-root <本地目录> <云盘目录>');
        process.exit(1);
      }
      roots.push({ localDir, remoteFolder });
    }
    if (args[i] === '--remove-root') {
      const index = Number(args[++i]);
      if (!Number.isInteger(index) || index < 1 || index > roots.length) {
        console.log(`同步目录序号无效，可删除范围: 1-${roots.length}`);
        process.exit(1);
      }
      if (roots.length === 1) {
        console.log('至少需要保留 1 个同步目录');
        process.exit(1);
      }
      roots.splice(index - 1, 1);
    }
    if (args[i] === '--safe-mode') current.safeMode = true;
    if (args[i] === '--mirror-delete') current.safeMode = false;
  }

  current.syncRoots = roots;
  current.localDir = roots[0].localDir;
  current.remoteFolder = roots[0].remoteFolder;
  const saved = saveConfig(current);
  printConfig('配置已更新', { ...getRuntimeConfig(), safeMode: saved.safeMode });
}

function printConfig(title, runtimeConfig) {
  console.log(`${title}:`);
  console.log('  同步目录:');
  runtimeConfig.syncRoots.forEach((root, index) => {
    console.log(`    ${index + 1}. ${root.localDir}  →  ${root.localDirAbs}  =>  ${root.remoteFolder}`);
  });
  console.log(`  安全模式: ${runtimeConfig.safeMode ? '开启（不删除云端文件）' : '关闭（镜像删除云端文件）'}`);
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

function runtimeConfigForRoot(runtimeConfig, root) {
  return {
    ...runtimeConfig,
    localDir: root.localDir,
    remoteFolder: root.remoteFolder,
    localDirAbs: root.localDirAbs,
  };
}

function configSignature(runtimeConfig) {
  return JSON.stringify({
    safeMode: runtimeConfig.safeMode,
    syncRoots: runtimeConfig.syncRoots.map(root => ({
      localDirAbs: path.resolve(root.localDirAbs),
      remoteFolder: root.remoteFolder,
    })),
  });
}

function isPathInside(rootAbs, targetPath) {
  const relative = path.relative(path.resolve(rootAbs), path.resolve(targetPath));
  return relative === '' || (!!relative && !relative.startsWith('..') && !path.isAbsolute(relative));
}

function rootForPath(runtimeConfig, targetPath) {
  return runtimeConfig.syncRoots
    .filter(root => isPathInside(root.localDirAbs, targetPath))
    .sort((a, b) => b.localDirAbs.length - a.localDirAbs.length)[0] || null;
}

function relativeToRoot(runtimeConfig, targetPath) {
  const root = rootForPath(runtimeConfig, targetPath);
  if (!root) return path.basename(targetPath);
  return path.relative(root.localDirAbs, targetPath);
}

async function doSync() {
  const runtimeConfig = getRuntimeConfig();
  emit('sync_start', {});
  for (const root of runtimeConfig.syncRoots) {
    const rootConfig = runtimeConfigForRoot(runtimeConfig, root);
    try {
      if (!fs.existsSync(rootConfig.localDirAbs)) {
        emit('skip', {
          path: rootConfig.localDir,
          name: rootConfig.localDir,
          size: 0,
          sizeStr: '',
          reason: 'missing_root',
          detail: '本地同步目录不存在，已跳过'
        });
        continue;
      }

      const folder = await api.findOrCreateFolder(rootConfig.remoteFolder);
      await syncDirectory({
        localDir: rootConfig.localDirAbs,
        remoteParentId: folder.id,
        runtimeConfig: rootConfig,
        emit,
        apiModule: api,
        dbModule: db,
        fsModule: fs,
        concurrency: CONCURRENCY,
      });
    } catch (err) {
      if (isReauthError(err)) {
        emitAuthExpired(err);
        throw err;
      }
      emit('upload_fail', {
        path: rootConfig.localDir,
        name: rootConfig.remoteFolder,
        error: `同步目录失败: ${err?.message || String(err)}`
      });
    }
  }
  emit('sync_done', {});
}

async function doWatch() {
  await doSync();

  let runtimeConfig = getRuntimeConfig();
  let watchedConfigSignature = configSignature(runtimeConfig);
  emit('watch_start', {});

  const { default: chokidar } = await import('chokidar');
  const watcher = chokidar.watch(runtimeConfig.syncRoots.map(root => root.localDirAbs), {
    ignored: targetPath => shouldIgnoreName(path.basename(targetPath)),
    persistent: true,
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 5000, pollInterval: 1000 }
  });

  const batchScheduler = createBatchScheduler(async batch => {
    for (const filePath of batch) {
      const root = rootForPath(runtimeConfig, filePath);
      if (!root) continue;
      try {
        await syncChangedFile({
          filePath,
          runtimeConfig: runtimeConfigForRoot(runtimeConfig, root),
          emit,
          apiModule: api,
          dbModule: db,
          fsModule: fs,
        });
      } catch (err) {
        emitOperationError('同步文件变化', filePath, path.basename(filePath), err);
      }
    }
  }, 3000, { setTimeout, clearTimeout }, err => {
    if (isReauthError(err)) {
      emitAuthExpired(err);
      return;
    }
    emit('upload_fail', { path: '', name: '批量同步', error: `批量同步失败: ${errorMessage(err)}` });
  });

  const pendingFileDeletes = new Map();
  const pendingDirDeletes = new Map();
  let patchRunning = false;
  let closed = false;

  const stopWatchForAuthExpired = err => {
    emitAuthExpired(err);
    if (closed) return;
    void closeWatch(false).catch(closeErr => {
      emit('upload_fail', { path: '', name: '停止监听', error: `登录过期后停止监听失败: ${errorMessage(closeErr)}` });
    });
  };

  const emitOperationError = (operation, targetPath, name, err) => {
    if (isReauthError(err)) {
      stopWatchForAuthExpired(err);
      return;
    }
    emit('upload_fail', {
      path: relativeToRoot(runtimeConfig, targetPath),
      name: name || path.basename(targetPath),
      error: `${operation}失败: ${errorMessage(err)}`
    });
  };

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

  const tokenKeepAliveIntervalId = setInterval(() => {
    void api.ensureFreshToken().catch(err => {
      if (isReauthError(err)) {
        stopWatchForAuthExpired(err);
        return;
      }
      emit('upload_fail', { path: '', name: '授权保活', error: `授权保活失败: ${errorMessage(err)}` });
    });
  }, TOKEN_KEEP_ALIVE_INTERVAL);

  const closeWatch = async (emitStop = true) => {
    if (closed) return;
    closed = true;
    clearInterval(tokenKeepAliveIntervalId);
    clearInterval(patchIntervalId);
    process.off('SIGINT', onSigint);
    fs.unwatchFile(runtimeConfig.configFile, onConfigFileChange);
    batchScheduler.cancel();
    clearTrackedTimers();
    await watcher.close();
    if (emitStop) emit('watch_stop', {});
  };

  const restartWatchIfConfigChanged = async () => {
    const freshConfig = getRuntimeConfig();
    const freshSignature = configSignature(freshConfig);
    if (freshSignature === watchedConfigSignature) {
      runtimeConfig = freshConfig;
      return false;
    }

    emit('skip', {
      path: '',
      name: '同步目录配置已变更',
      size: 0,
      sizeStr: '',
      reason: 'config_change',
      detail: '正在重启watch...'
    });
    await closeWatch();
    watchedConfigSignature = freshSignature;
    return doWatch().then(() => true);
  };

  const onConfigFileChange = () => {
    void restartWatchIfConfigChanged().catch(err => {
      if (isReauthError(err)) {
        stopWatchForAuthExpired(err);
        return;
      }
      emit('upload_fail', { path: '', name: '配置监听', error: `配置变更处理失败: ${errorMessage(err)}` });
    });
  };
  fs.watchFile(runtimeConfig.configFile, { interval: 1000 }, onConfigFileChange);

  watcher.on('add', filePath => {
    const root = rootForPath(runtimeConfig, filePath);
    if (!root) return;
    const match = findPendingRenameMatch(pendingFileDeletes, path.dirname(filePath), path.basename(filePath));
    if (!match) {
      batchScheduler.enqueue(filePath);
      return;
    }

    void (async () => {
      const latestRoot = rootForPath(runtimeConfig, filePath);
      if (!latestRoot) return;
      const rootConfig = runtimeConfigForRoot(runtimeConfig, latestRoot);
      try {
        const dbRecord = db.getFile(match.entry.oldPath);
        const canRename = await isFileRenameContentMatch({
          filePath,
          dbRecord,
          fsModule: fs,
          hashFile: db.sha256,
        });

        if (canRename) {
          clearTimeout(match.entry.timer);
          pendingFileDeletes.delete(match.key);
          await api.renameFile(dbRecord.remote_id, path.basename(filePath));
          db.removeFile(match.entry.oldPath);
          const stat = fs.statSync(filePath);
          db.upsertFile(filePath, dbRecord.remote_id, dbRecord.remote_parent, path.basename(filePath), dbRecord.size, dbRecord.sha256, stat.mtimeMs);
          emit('skip', {
            path: path.relative(rootConfig.localDirAbs, filePath),
            name: path.basename(filePath),
            size: 0,
            sizeStr: '',
            reason: 'renamed',
            detail: `重命名: ${path.basename(match.entry.oldPath)} → ${path.basename(filePath)}`
          });
          return;
        }
        clearTimeout(match.entry.timer);
        pendingFileDeletes.delete(match.key);
        emit('skip', {
          path: path.relative(rootConfig.localDirAbs, filePath),
          name: path.basename(filePath),
          size: 0,
          sizeStr: '',
          reason: 'rename_content_changed',
          detail: '重命名时内容已变化：保留云端旧文件，上传新文件'
        });
      } catch (err) {
        clearTimeout(match.entry.timer);
        pendingFileDeletes.delete(match.key);
        emitOperationError('重命名', filePath, path.basename(filePath), err);
      }
      batchScheduler.enqueue(filePath);
    })();
  });

  watcher.on('change', filePath => {
    if (!rootForPath(runtimeConfig, filePath)) return;
    batchScheduler.enqueue(filePath);
  });

  watcher.on('unlinkDir', dirPath => {
    const root = rootForPath(runtimeConfig, dirPath);
    if (!root) return;
    const rootConfig = runtimeConfigForRoot(runtimeConfig, root);
    if (path.resolve(dirPath) === path.resolve(rootConfig.localDirAbs)) return;

    const relativePath = path.relative(rootConfig.localDirAbs, dirPath);
    const oldName = path.basename(dirPath);
    const pendingKey = path.dirname(dirPath) + '::' + oldName;
    const entry = {
      oldName,
    };
    pendingDirDeletes.set(pendingKey, entry);
    entry.timer = setTimeout(async () => {
      pendingDirDeletes.delete(pendingKey);
      if (runtimeConfig.safeMode) {
        emit('skip', { path: relativePath, name: oldName, size: 0, sizeStr: '', reason: 'safe_mode', detail: '安全模式：跳过云端删除目录' });
        db.removeFilesUnder(dirPath);
        return;
      }

      try {
        const dbRecord = db.getFile(dirPath);
        if (!dbRecord?.remote_id) {
          emit('skip', {
            path: relativePath,
            name: oldName,
            size: 0,
            sizeStr: '',
            reason: 'untracked_remote',
            detail: '镜像删除保护：目录未由本工具记录，跳过云端目录删除'
          });
          db.removeFilesUnder(dirPath);
          return;
        }

        await api.deleteFile(dbRecord.remote_id);
        emit('skip', { path: relativePath, name: oldName, size: 0, sizeStr: '', reason: 'deleted', detail: '已从云端删除目录' });
        db.removeFilesUnder(dirPath);
      } catch (err) {
        emitOperationError('云端删除目录', dirPath, oldName, err);
      }
    }, 2000);
  });

  watcher.on('addDir', dirPath => {
    const root = rootForPath(runtimeConfig, dirPath);
    if (!root) return;
    const rootConfig = runtimeConfigForRoot(runtimeConfig, root);
    if (path.resolve(dirPath) === path.resolve(rootConfig.localDirAbs)) return;

    const relativePath = path.relative(rootConfig.localDirAbs, dirPath);
    const newName = path.basename(dirPath);
    void (async () => {
      try {
        const rootFolder = await api.findOrCreateFolder(rootConfig.remoteFolder);
        const parts = relativePath.split(path.sep).filter(Boolean);
        const parentFolder = parts.length > 1
          ? await api.ensureFolderPath(parts.slice(0, -1), rootFolder.id)
          : rootFolder;
        const remoteFolder = parts.length > 0
          ? await api.findOrCreateFolder(parts[parts.length - 1], parentFolder.id)
          : parentFolder;
        const stat = fs.statSync(dirPath);
        db.upsertFile(dirPath, remoteFolder.id, parentFolder.id, newName, 0, '', stat.mtimeMs, true);
        emit('mkdir', { path: relativePath });
      } catch (err) {
        emitOperationError('创建云端目录', dirPath, newName, err);
      }
    })();
  });

  watcher.on('unlink', filePath => {
    const root = rootForPath(runtimeConfig, filePath);
    if (!root) return;
    const rootConfig = runtimeConfigForRoot(runtimeConfig, root);
    const entry = buildPendingRenameEntry(filePath);
    const pendingKey = entry.parentDir + '::' + entry.oldName;
    pendingFileDeletes.set(pendingKey, entry);
    entry.timer = setTimeout(async () => {
      pendingFileDeletes.delete(pendingKey);
      const relativePath = path.relative(rootConfig.localDirAbs, filePath);
      if (runtimeConfig.safeMode) {
        emit('skip', { path: relativePath, name: entry.oldName, size: 0, sizeStr: '', reason: 'safe_mode', detail: '安全模式：跳过云端删除文件' });
        db.removeFile(filePath);
        return;
      }

      try {
        const dbRecord = db.getFile(filePath);
        if (!dbRecord?.remote_id) {
          emit('skip', {
            path: relativePath,
            name: entry.oldName,
            size: 0,
            sizeStr: '',
            reason: 'untracked_remote',
            detail: '镜像删除保护：文件未由本工具记录，跳过云端删除'
          });
          db.removeFile(filePath);
          return;
        }

        await api.deleteFile(dbRecord.remote_id);
        emit('skip', { path: relativePath, name: entry.oldName, size: 0, sizeStr: '', reason: 'deleted', detail: '已从云端删除' });
      } catch (err) {
        emitOperationError('云端删除文件', filePath, entry.oldName, err);
      }
      db.removeFile(filePath);
    }, 1500);
  });

  const patchScan = async () => {
    if (patchRunning || closed) return;
    patchRunning = true;
    try {
      const restarted = await restartWatchIfConfigChanged();
      if (restarted) return;

      const allFiles = runtimeConfig.syncRoots.flatMap(root => {
        if (!fs.existsSync(root.localDirAbs)) {
          emit('skip', {
            path: root.localDir,
            name: root.localDir,
            size: 0,
            sizeStr: '',
            reason: 'missing_root',
            detail: '本地同步目录不存在，已跳过'
          });
          return [];
        }
        return walkVisibleFiles(root.localDirAbs, fs);
      });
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
    } catch (err) {
      if (isReauthError(err)) {
        stopWatchForAuthExpired(err);
        return;
      }
      emit('upload_fail', { path: '', name: '定时补扫', error: `定时补扫失败: ${errorMessage(err)}` });
    } finally {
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
  if (isReauthError(err)) {
    emitAuthExpired(err);
  } else {
    emit('upload_fail', { path: '', name: '', error: '进程崩溃: ' + (err.stack || err.message) });
    console.error(err);
  }
  process.exit(1);
});
