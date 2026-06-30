import test from 'node:test';
import assert from 'node:assert/strict';

import { syncChangedFile, syncDirectory, uploadOneFile } from '../lib/sync-engine.js';

test('syncDirectory emits a failure when remote delete fails', async () => {
  const events = [];
  const apiModule = {
    listFiles: async () => ({
      files: [{ id: 'remote-old', fileName: 'old.txt', size: 12 }],
    }),
    deleteFile: async () => {
      throw new Error('delete denied');
    },
  };
  const fsModule = {
    readdirSync: () => [],
  };

  await syncDirectory({
    localDir: '/tmp/local/sub',
    remoteParentId: 'root',
    runtimeConfig: { localDirAbs: '/tmp/local', remoteFolder: 'Desktop', safeMode: false },
    emit: (type, data) => events.push({ type, ...data }),
    apiModule,
    dbModule: {
      getFileByRemoteId: () => ({ remote_parent: 'root' }),
    },
    fsModule,
    rootDir: '/tmp/local',
  });

  assert.deepEqual(events, [{
    type: 'upload_fail',
    path: 'sub/old.txt',
    name: 'old.txt',
    error: '云端删除失败: delete denied',
  }]);
});

test('syncDirectory propagates reauth errors from remote delete', async () => {
  const events = [];
  const reauthError = new Error('登录已失效，请重新授权');
  reauthError.needsReauth = true;
  const apiModule = {
    listFiles: async () => ({
      files: [{ id: 'remote-old', fileName: 'old.txt', size: 12 }],
    }),
    deleteFile: async () => {
      throw reauthError;
    },
  };
  const fsModule = {
    readdirSync: () => [],
  };

  await assert.rejects(
    syncDirectory({
      localDir: '/tmp/local/sub',
      remoteParentId: 'root',
      runtimeConfig: { localDirAbs: '/tmp/local', remoteFolder: 'Desktop', safeMode: false },
      emit: (type, data) => events.push({ type, ...data }),
      apiModule,
      dbModule: {
        getFileByRemoteId: () => ({ remote_parent: 'root' }),
      },
      fsModule,
      rootDir: '/tmp/local',
    }),
    err => err === reauthError
  );

  assert.deepEqual(events, []);
});


test('syncDirectory skips remote deletes in safe mode', async () => {
  const events = [];
  let deleteCalled = false;
  const apiModule = {
    listFiles: async () => ({
      files: [{ id: 'remote-old', fileName: 'old.txt', size: 12 }],
    }),
    deleteFile: async () => {
      deleteCalled = true;
    },
  };
  const fsModule = {
    readdirSync: () => [],
  };

  await syncDirectory({
    localDir: '/tmp/local',
    remoteParentId: 'root',
    runtimeConfig: { localDirAbs: '/tmp/local', remoteFolder: 'Desktop', safeMode: true },
    emit: (type, data) => events.push({ type, ...data }),
    apiModule,
    dbModule: {},
    fsModule,
    rootDir: '/tmp/local',
  });

  assert.equal(deleteCalled, false);
  assert.deepEqual(events, [{
    type: 'skip',
    path: 'old.txt',
    name: 'old.txt',
    size: 12,
    sizeStr: '12 B',
    reason: 'safe_mode',
    detail: '安全模式：跳过云端删除',
  }]);
});

test('syncDirectory protects untracked remote files when mirror delete is enabled', async () => {
  const events = [];
  let deleteCalled = false;
  const apiModule = {
    listFiles: async () => ({
      files: [{ id: 'remote-manual', fileName: 'manual.txt', size: 12 }],
    }),
    deleteFile: async () => {
      deleteCalled = true;
    },
  };
  const fsModule = {
    readdirSync: () => [],
  };

  await syncDirectory({
    localDir: '/tmp/local/sub',
    remoteParentId: 'root',
    runtimeConfig: { localDirAbs: '/tmp/local', remoteFolder: 'Desktop', safeMode: false },
    emit: (type, data) => events.push({ type, ...data }),
    apiModule,
    dbModule: {
      getFileByRemoteId: () => null,
    },
    fsModule,
    rootDir: '/tmp/local',
  });

  assert.equal(deleteCalled, false);
  assert.deepEqual(events, [{
    type: 'skip',
    path: 'sub/manual.txt',
    name: 'manual.txt',
    size: 12,
    sizeStr: '12 B',
    reason: 'untracked_remote',
    detail: '镜像删除保护：云端文件未由本工具记录，跳过删除',
  }]);
});

test('syncDirectory protects a completely empty root from mirror bulk delete', async () => {
  const events = [];
  let deleteCalled = false;
  const apiModule = {
    listFiles: async () => ({
      files: [{ id: 'remote-tracked', fileName: 'tracked.txt', size: 12 }],
    }),
    deleteFile: async () => {
      deleteCalled = true;
    },
  };
  const fsModule = {
    readdirSync: () => [],
  };

  await syncDirectory({
    localDir: '/tmp/local',
    remoteParentId: 'root',
    runtimeConfig: { localDirAbs: '/tmp/local', remoteFolder: 'Desktop', safeMode: false },
    emit: (type, data) => events.push({ type, ...data }),
    apiModule,
    dbModule: {
      getFileByRemoteId: () => ({ remote_parent: 'root' }),
    },
    fsModule,
    rootDir: '/tmp/local',
  });

  assert.equal(deleteCalled, false);
  assert.deepEqual(events, [{
    type: 'skip',
    path: '.',
    name: 'local',
    size: 0,
    sizeStr: '',
    reason: 'empty_root_protection',
    detail: '镜像删除保护：同步根目录为空，跳过云端批量删除',
  }]);
});

test('syncDirectory records remote folder ids for local directories', async () => {
  const upserts = [];
  const apiModule = {
    listFiles: async query => {
      if (query.includes("'root'")) {
        return {
          files: [{
            id: 'remote-folder',
            fileName: 'Projects',
            mimeType: 'application/vnd.huawei-apps.folder',
          }],
        };
      }
      return { files: [] };
    },
  };
  const fsModule = {
    readdirSync: localDir => {
      if (localDir === '/tmp/local') {
        return [{ name: 'Projects', isDirectory: () => true, isFile: () => false }];
      }
      return [];
    },
    statSync: () => ({ mtimeMs: 1234 }),
  };

  await syncDirectory({
    localDir: '/tmp/local',
    remoteParentId: 'root',
    runtimeConfig: { localDirAbs: '/tmp/local', remoteFolder: 'Desktop', safeMode: true },
    emit: () => {},
    apiModule,
    dbModule: {
      upsertFile: (...args) => upserts.push(args),
    },
    fsModule,
    rootDir: '/tmp/local',
  });

  assert.deepEqual(upserts, [[
    '/tmp/local/Projects',
    'remote-folder',
    'root',
    'Projects',
    0,
    '',
    1234,
    true,
  ]]);
});

test('syncDirectory mirror-deletes tracked remote folders', async () => {
  const events = [];
  const deleted = [];
  const apiModule = {
    listFiles: async () => ({
      files: [{
        id: 'remote-folder',
        fileName: 'OldProjects',
        mimeType: 'application/vnd.huawei-apps.folder',
        size: 0,
      }],
    }),
    deleteFile: async id => {
      deleted.push(id);
    },
  };
  const fsModule = {
    readdirSync: () => [],
  };

  await syncDirectory({
    localDir: '/tmp/local/sub',
    remoteParentId: 'root',
    runtimeConfig: { localDirAbs: '/tmp/local', remoteFolder: 'Desktop', safeMode: false },
    emit: (type, data) => events.push({ type, ...data }),
    apiModule,
    dbModule: {
      getFileByRemoteId: () => ({ remote_parent: 'root', is_dir: 1 }),
    },
    fsModule,
    rootDir: '/tmp/local',
  });

  assert.deepEqual(deleted, ['remote-folder']);
  assert.deepEqual(events, [{
    type: 'skip',
    path: 'sub/OldProjects',
    name: 'OldProjects',
    size: 0,
    sizeStr: '0 B',
    reason: 'deleted',
    detail: '本地已删除，云端同步删除',
  }]);
});

test('uploadOneFile treats delayed cloud commit as success after confirmation timeout', async () => {
  const events = [];
  let listCalls = 0;
  const apiModule = {
    uploadFile: async () => {
      throw new Error('上传确认超时，将在下次同步时自动重试');
    },
    listFiles: async () => {
      listCalls += 1;
      return {
        files: listCalls < 2 ? [] : [{
          id: 'remote-1',
          fileName: 'photo.jpg',
          size: 42,
          sha256: 'hash-1',
        }],
      };
    },
  };
  const dbModule = {
    sha256: async () => 'hash-1',
    upsertFile: () => {},
  };
  const fsModule = {
    statSync: () => ({ isFile: () => true, size: 42, mtimeMs: 1234 }),
  };

  const uploaded = await uploadOneFile({
    localPath: '/tmp/photo.jpg',
    remoteParentId: 'parent',
    name: 'photo.jpg',
    stat: { size: 42, mtimeMs: 1234 },
    relPath: 'photo.jpg',
    reason: 'new',
    emit: (type, data) => events.push({ type, ...data }),
    apiModule,
    dbModule,
    fsModule,
    confirmAttempts: 2,
    confirmDelayBaseMs: 1,
  });

  assert.equal(uploaded, true);
  assert.equal(events.at(-1).type, 'upload_done');
  assert.equal(events.at(-1).remoteId, 'remote-1');
});

test('uploadOneFile propagates reauth errors without upload_fail', async () => {
  const events = [];
  const reauthError = new Error('登录已失效，请重新授权');
  reauthError.needsReauth = true;
  const apiModule = {
    uploadFile: async () => {
      throw reauthError;
    },
  };
  const dbModule = {
    sha256: async () => 'hash-1',
    upsertFile: () => {},
  };

  await assert.rejects(
    uploadOneFile({
      localPath: '/tmp/photo.jpg',
      remoteParentId: 'parent',
      name: 'photo.jpg',
      stat: { size: 42, mtimeMs: 1234 },
      relPath: 'photo.jpg',
      reason: 'new',
      emit: (type, data) => events.push({ type, ...data }),
      apiModule,
      dbModule,
    }),
    err => err === reauthError
  );

  assert.deepEqual(events, [{
    type: 'upload_start',
    path: 'photo.jpg',
    name: 'photo.jpg',
    size: 42,
    sizeStr: '42 B',
    reason: 'new',
  }]);
});

test('uploadOneFile propagates reauth errors from cloud confirmation', async () => {
  const events = [];
  const reauthError = new Error('登录已失效，请重新授权');
  reauthError.needsReauth = true;
  const apiModule = {
    uploadFile: async () => {
      throw new Error('上传确认超时，将在下次同步时自动重试');
    },
    listFiles: async () => {
      throw reauthError;
    },
  };
  const dbModule = {
    sha256: async () => 'hash-1',
    upsertFile: () => {},
  };

  await assert.rejects(
    uploadOneFile({
      localPath: '/tmp/photo.jpg',
      remoteParentId: 'parent',
      name: 'photo.jpg',
      stat: { size: 42, mtimeMs: 1234 },
      relPath: 'photo.jpg',
      reason: 'new',
      emit: (type, data) => events.push({ type, ...data }),
      apiModule,
      dbModule,
      confirmAttempts: 1,
      confirmDelayBaseMs: 1,
    }),
    err => err === reauthError
  );

  assert.deepEqual(events, [{
    type: 'upload_start',
    path: 'photo.jpg',
    name: 'photo.jpg',
    size: 42,
    sizeStr: '42 B',
    reason: 'new',
  }]);
});


test('uploadOneFile does not treat same-size existing update as success without hash match', async () => {
  const events = [];
  const apiModule = {
    uploadFile: async () => {
      throw new Error('上传确认超时，将在下次同步时自动重试');
    },
    listFiles: async () => ({
      files: [{
        id: 'existing-1',
        fileName: 'report.xlsx',
        size: 42,
        sha256: 'old-hash',
      }],
    }),
  };
  const dbModule = {
    sha256: async () => 'new-hash',
    upsertFile: () => {},
  };

  const uploaded = await uploadOneFile({
    localPath: '/tmp/report.xlsx',
    remoteParentId: 'parent',
    name: 'report.xlsx',
    stat: { size: 42, mtimeMs: 1234 },
    existing: { id: 'existing-1' },
    relPath: 'report.xlsx',
    reason: 'modified',
    emit: (type, data) => events.push({ type, ...data }),
    apiModule,
    dbModule,
    confirmAttempts: 1,
  });

  assert.equal(uploaded, false);
  assert.equal(events.at(-1).type, 'upload_fail');
});

test('uploadOneFile does not record success when local file changes during upload', async () => {
  const events = [];
  let upsertCalled = false;
  const fsModule = {
    statSync: () => ({ isFile: () => true, size: 120, mtimeMs: 2000 }),
  };
  const apiModule = {
    uploadFile: async (_localPath, _remoteParentId, _existingFileId, onProgress) => {
      onProgress?.(100, 100);
      return { id: 'remote-1' };
    },
  };
  const dbModule = {
    sha256: async () => 'hash-1',
    upsertFile: () => { upsertCalled = true; },
  };

  const uploaded = await uploadOneFile({
    localPath: '/tmp/changing.txt',
    remoteParentId: 'parent',
    name: 'changing.txt',
    stat: { size: 100, mtimeMs: 1000 },
    relPath: 'changing.txt',
    reason: 'modified',
    emit: (type, data) => events.push({ type, ...data }),
    apiModule,
    dbModule,
    fsModule,
  });

  assert.equal(uploaded, false);
  assert.equal(upsertCalled, false);
  assert.equal(events.at(-1).type, 'upload_fail');
  assert.equal(events.at(-1).error, '文件在上传过程中发生变化，将在下次同步时重试');
});

test('syncChangedFile emits a visible skip for empty files', async () => {
  const events = [];
  const fsModule = {
    existsSync: () => true,
    statSync: () => ({ isFile: () => true, size: 0 }),
  };

  const synced = await syncChangedFile({
    filePath: '/tmp/root/empty.txt',
    runtimeConfig: { localDirAbs: '/tmp/root', remoteFolder: 'Desktop' },
    emit: (type, data) => events.push({ type, ...data }),
    apiModule: {},
    dbModule: {},
    fsModule,
  });

  assert.equal(synced, false);
  assert.deepEqual(events, [{
    type: 'skip',
    path: 'empty.txt',
    name: 'empty.txt',
    size: 0,
    sizeStr: '0 B',
    reason: 'empty',
    detail: '空文件，跳过',
  }]);
});
