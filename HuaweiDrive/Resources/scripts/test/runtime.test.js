import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { getRuntimeConfig, normalizeMtimeMs, saveConfig, toRemoteName } from '../lib/runtime.js';

test('getRuntimeConfig reloads updated config from disk', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-drive-config-'));
  const configFile = path.join(tempDir, 'config.json');

  saveConfig({ localDir: '~/Desktop', remoteFolder: 'Desktop' }, configFile);
  saveConfig({ localDir: '~/Documents', remoteFolder: 'Archive' }, configFile);

  const runtimeConfig = getRuntimeConfig(configFile);
  assert.equal(runtimeConfig.remoteFolder, 'Archive');
  assert.ok(runtimeConfig.localDirAbs.endsWith(path.join('Documents')));
});

test('normalizeMtimeMs floors fractional milliseconds', () => {
  assert.equal(normalizeMtimeMs(12.98), 12);
  assert.equal(normalizeMtimeMs(undefined), 0);
});

test('toRemoteName normalizes colon characters for Huawei Drive uploads', () => {
  assert.equal(toRemoteName('微信:企微ID识别.pptx'), '微信-企微ID识别.pptx');
  assert.equal(toRemoteName('正常文件名.txt'), '正常文件名.txt');
});
