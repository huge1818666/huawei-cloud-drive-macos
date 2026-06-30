import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  getRuntimeConfig,
  normalizeConfig,
  normalizeMtimeMs,
  saveConfig,
  shouldIgnoreName,
  toRemoteName,
  validateSyncRoots,
  walkVisibleFiles,
} from '../lib/runtime.js';

test('getRuntimeConfig reloads updated config from disk', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-drive-config-'));
  const configFile = path.join(tempDir, 'config.json');

  saveConfig({ localDir: '~/Desktop', remoteFolder: 'Desktop' }, configFile);
  saveConfig({ localDir: '~/Documents', remoteFolder: 'Archive' }, configFile);

  const runtimeConfig = getRuntimeConfig(configFile);
  assert.equal(runtimeConfig.remoteFolder, 'Archive');
  assert.equal(runtimeConfig.safeMode, true);
  assert.ok(runtimeConfig.localDirAbs.endsWith(path.join('Documents')));
});

test('saveConfig preserves explicit safeMode setting', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-drive-config-'));
  const configFile = path.join(tempDir, 'config.json');

  saveConfig({ localDir: '~/Desktop', remoteFolder: 'Desktop', safeMode: false }, configFile);

  const runtimeConfig = getRuntimeConfig(configFile);
  assert.equal(runtimeConfig.safeMode, false);
});

test('normalizeConfig upgrades legacy single-root config to syncRoots', () => {
  const config = normalizeConfig({ localDir: '~/Documents', remoteFolder: 'Work' });

  assert.equal(config.localDir, '~/Documents');
  assert.equal(config.remoteFolder, 'Work');
  assert.deepEqual(config.syncRoots, [{ localDir: '~/Documents', remoteFolder: 'Work' }]);
});

test('getRuntimeConfig expands multiple sync roots', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-drive-config-'));
  const configFile = path.join(tempDir, 'config.json');

  saveConfig({
    syncRoots: [
      { localDir: '~/Desktop', remoteFolder: 'Desktop' },
      { localDir: '~/Documents', remoteFolder: 'Documents' },
    ],
  }, configFile);

  const runtimeConfig = getRuntimeConfig(configFile);
  assert.equal(runtimeConfig.localDir, '~/Desktop');
  assert.equal(runtimeConfig.remoteFolder, 'Desktop');
  assert.equal(runtimeConfig.syncRoots.length, 2);
  assert.ok(runtimeConfig.syncRoots[0].localDirAbs.endsWith(path.join('Desktop')));
  assert.ok(runtimeConfig.syncRoots[1].localDirAbs.endsWith(path.join('Documents')));
});

test('validateSyncRoots rejects duplicate and nested roots', () => {
  assert.throws(() => validateSyncRoots([
    { localDir: '~/Documents', remoteFolder: 'Documents' },
    { localDir: '~/Documents', remoteFolder: 'Documents2' },
  ]), /同步目录重复/);

  assert.throws(() => validateSyncRoots([
    { localDir: '~/Documents', remoteFolder: 'Documents' },
    { localDir: '~/Documents/Work', remoteFolder: 'Work' },
  ]), /同步目录不能互相嵌套/);

  assert.throws(() => validateSyncRoots([
    { localDir: '~/Documents', remoteFolder: 'Archive' },
    { localDir: '~/Downloads', remoteFolder: 'Archive' },
  ]), /云盘目录重复/);
});

test('normalizeMtimeMs floors fractional milliseconds', () => {
  assert.equal(normalizeMtimeMs(12.98), 12);
  assert.equal(normalizeMtimeMs(undefined), 0);
});

test('toRemoteName normalizes colon characters for Huawei Drive uploads', () => {
  assert.equal(toRemoteName('微信:企微ID识别.pptx'), '微信-企微ID识别.pptx');
  assert.equal(toRemoteName('正常文件名.txt'), '正常文件名.txt');
});

test('shouldIgnoreName skips generated dependency, cache, and browser profile entries', () => {
  assert.equal(shouldIgnoreName('node_modules'), true);
  assert.equal(shouldIgnoreName('dist'), true);
  assert.equal(shouldIgnoreName('build'), true);
  assert.equal(shouldIgnoreName('profiles'), true);
  assert.equal(shouldIgnoreName('venv'), true);
  assert.equal(shouldIgnoreName('timesfm-venv'), true);
  assert.equal(shouldIgnoreName('project_venv'), true);
  assert.equal(shouldIgnoreName('site-packages'), true);
  assert.equal(shouldIgnoreName('__pypackages__'), true);
  assert.equal(shouldIgnoreName('__pycache__'), true);
  assert.equal(shouldIgnoreName('browser_client.cpython-314.pyc'), true);
  assert.equal(shouldIgnoreName('src'), false);
  assert.equal(shouldIgnoreName('README.md'), false);
});

test('walkVisibleFiles does not descend into ignored generated directories', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-drive-ignore-'));
  const srcDir = path.join(tempDir, 'src');
  const nodeModulesDir = path.join(tempDir, 'node_modules');
  const profilesDir = path.join(tempDir, 'profiles');
  const venvDir = path.join(tempDir, 'runtime', 'timesfm-venv');
  const sitePackagesDir = path.join(tempDir, 'runtime', 'python', 'site-packages');
  const pycacheDir = path.join(tempDir, '__pycache__');
  fs.mkdirSync(srcDir);
  fs.mkdirSync(nodeModulesDir);
  fs.mkdirSync(profilesDir);
  fs.mkdirSync(venvDir, { recursive: true });
  fs.mkdirSync(sitePackagesDir, { recursive: true });
  fs.mkdirSync(pycacheDir);
  fs.writeFileSync(path.join(srcDir, 'index.js'), 'console.log("ok");\n');
  fs.writeFileSync(path.join(srcDir, 'module.pyc'), 'generated\n');
  fs.writeFileSync(path.join(nodeModulesDir, 'package.js'), 'generated\n');
  fs.writeFileSync(path.join(profilesDir, 'Cookies'), 'runtime\n');
  fs.writeFileSync(path.join(venvDir, 'amax.h'), 'generated\n');
  fs.writeFileSync(path.join(sitePackagesDir, 'amax.h'), 'generated\n');
  fs.writeFileSync(path.join(pycacheDir, 'module.cpython-314.pyc'), 'generated\n');

  const files = walkVisibleFiles(tempDir).map(file => path.relative(tempDir, file)).sort();

  assert.deepEqual(files, [path.join('src', 'index.js')]);
});
