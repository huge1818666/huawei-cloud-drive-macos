import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const DATA_DIR = path.join(__dirname, '..');
export const DEFAULT_CONFIG_FILE = path.join(DATA_DIR, 'config.json');
export const DEFAULT_SYNC_ROOT = Object.freeze({ localDir: '~/Desktop', remoteFolder: 'Desktop' });
export const DEFAULT_CONFIG = Object.freeze({
  ...DEFAULT_SYNC_ROOT,
  syncRoots: [DEFAULT_SYNC_ROOT],
  safeMode: true
});
export const SKIP = new Set([
  '.DS_Store',
  '.localized',
  'Icon\r',
  '.hw-drive.db',
  '.hw-drive-state.json',
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  'target',
  'profiles',
  'venv',
  'env',
  'virtualenv',
  'site-packages',
  '__pypackages__',
  'pip-wheel-metadata',
  '__pycache__',
  'DerivedData',
  '.next',
  '.nuxt',
  '.git',
]);
export const GENERATED_FILE_SUFFIXES = ['.pyc', '.pyo'];
export const GENERATED_NAME_SUFFIXES = ['-venv', '_venv'];
export const CONCURRENCY = 1;
export const PATCH_INTERVAL = 5 * 60 * 1000;

export function expandTilde(p, homeDir = os.homedir()) {
  return p.startsWith('~') ? path.join(homeDir, p.slice(1)) : p;
}

function cleanString(value, fallback) {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function normalizeSyncRoot(root, fallback = DEFAULT_SYNC_ROOT) {
  return {
    localDir: cleanString(root?.localDir, fallback.localDir),
    remoteFolder: cleanString(root?.remoteFolder, fallback.remoteFolder),
  };
}

export function normalizeSyncRoots(config = {}) {
  const roots = Array.isArray(config.syncRoots)
    ? config.syncRoots.map(root => normalizeSyncRoot(root)).filter(root => root.localDir && root.remoteFolder)
    : [];

  if (roots.length > 0) return roots;

  return [normalizeSyncRoot({
    localDir: config.localDir,
    remoteFolder: config.remoteFolder,
  })];
}

function rootAbs(root) {
  return path.resolve(expandTilde(root.localDir));
}

function isPathInside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!!relative && !relative.startsWith('..') && !path.isAbsolute(relative));
}

export function validateSyncRoots(syncRoots) {
  const roots = normalizeSyncRoots({ syncRoots });
  const seenLocal = new Map();
  const seenRemote = new Map();
  const expanded = roots.map(root => ({ ...root, localDirAbs: rootAbs(root) }));

  for (const root of expanded) {
    const localKey = root.localDirAbs.toLocaleLowerCase();
    if (seenLocal.has(localKey)) {
      throw new Error(`同步目录重复: ${root.localDir}`);
    }
    seenLocal.set(localKey, root);

    const remoteKey = toRemoteName(root.remoteFolder).toLocaleLowerCase();
    if (seenRemote.has(remoteKey)) {
      throw new Error(`云盘目录重复: ${root.remoteFolder}`);
    }
    seenRemote.set(remoteKey, root);
  }

  for (let i = 0; i < expanded.length; i++) {
    for (let j = i + 1; j < expanded.length; j++) {
      const a = expanded[i];
      const b = expanded[j];
      if (isPathInside(a.localDirAbs, b.localDirAbs) || isPathInside(b.localDirAbs, a.localDirAbs)) {
        throw new Error(`同步目录不能互相嵌套: ${a.localDir} 和 ${b.localDir}`);
      }
    }
  }

  return roots;
}

export function normalizeConfig(config = {}) {
  const syncRoots = normalizeSyncRoots(config);
  const primaryRoot = syncRoots[0] || DEFAULT_SYNC_ROOT;
  return {
    localDir: primaryRoot.localDir,
    remoteFolder: primaryRoot.remoteFolder,
    syncRoots,
    safeMode: typeof config.safeMode === 'boolean' ? config.safeMode : DEFAULT_CONFIG.safeMode,
  };
}

export function loadConfig(configFile = DEFAULT_CONFIG_FILE) {
  try {
    return normalizeConfig(JSON.parse(fs.readFileSync(configFile, 'utf8')));
  } catch {
    return normalizeConfig(DEFAULT_CONFIG);
  }
}

export function saveConfig(config, configFile = DEFAULT_CONFIG_FILE) {
  const normalized = normalizeConfig(config);
  validateSyncRoots(normalized.syncRoots);
  fs.writeFileSync(configFile, JSON.stringify(normalized, null, 2) + '\n', 'utf8');
  return normalized;
}

export function getRuntimeConfig(configFile = DEFAULT_CONFIG_FILE) {
  const config = loadConfig(configFile);
  const syncRoots = config.syncRoots.map(root => ({
    ...root,
    localDirAbs: expandTilde(root.localDir),
  }));
  const primaryRoot = syncRoots[0];
  return {
    ...config,
    syncRoots,
    configFile,
    localDirAbs: primaryRoot.localDirAbs,
  };
}

export function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  return (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}

export function normalizeMtimeMs(value) {
  return Math.floor(Number(value) || 0);
}

export function escapeQueryValue(value) {
  return String(value ?? '').replace(/'/g, "\\'");
}

export function toRemoteName(name) {
  return String(name ?? '').replace(/:/g, '-');
}

export function shouldIgnoreName(name, skip = SKIP) {
  if (!name || skip.has(name) || name.startsWith('.')) return true;
  const lowerName = name.toLowerCase();
  return GENERATED_FILE_SUFFIXES.some(suffix => lowerName.endsWith(suffix))
    || GENERATED_NAME_SUFFIXES.some(suffix => lowerName.endsWith(suffix));
}

export function splitRelativePath(relativePath) {
  return relativePath.split(path.sep).filter(Boolean);
}

export function walkVisibleFiles(dir, fsModule = fs, skip = SKIP) {
  let files = [];
  for (const entry of fsModule.readdirSync(dir, { withFileTypes: true })) {
    if (shouldIgnoreName(entry.name, skip)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files = files.concat(walkVisibleFiles(fullPath, fsModule, skip));
    } else {
      files.push(fullPath);
    }
  }
  return files;
}
