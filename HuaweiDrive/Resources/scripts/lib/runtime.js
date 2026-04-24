import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const DATA_DIR = path.join(__dirname, '..');
export const DEFAULT_CONFIG_FILE = path.join(DATA_DIR, 'config.json');
export const DEFAULT_CONFIG = Object.freeze({ localDir: '~/Desktop', remoteFolder: 'Desktop' });
export const SKIP = new Set(['.DS_Store', '.localized', 'Icon\r', '.hw-drive.db']);
export const CONCURRENCY = 8;
export const PATCH_INTERVAL = 5 * 60 * 1000;

export function expandTilde(p, homeDir = os.homedir()) {
  return p.startsWith('~') ? path.join(homeDir, p.slice(1)) : p;
}

export function normalizeConfig(config = {}) {
  return {
    localDir: typeof config.localDir === 'string' && config.localDir.trim() ? config.localDir : DEFAULT_CONFIG.localDir,
    remoteFolder: typeof config.remoteFolder === 'string' && config.remoteFolder.trim() ? config.remoteFolder : DEFAULT_CONFIG.remoteFolder,
  };
}

export function loadConfig(configFile = DEFAULT_CONFIG_FILE) {
  try {
    return normalizeConfig(JSON.parse(fs.readFileSync(configFile, 'utf8')));
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveConfig(config, configFile = DEFAULT_CONFIG_FILE) {
  const normalized = normalizeConfig(config);
  fs.writeFileSync(configFile, JSON.stringify(normalized, null, 2) + '\n', 'utf8');
  return normalized;
}

export function getRuntimeConfig(configFile = DEFAULT_CONFIG_FILE) {
  const config = loadConfig(configFile);
  return {
    ...config,
    configFile,
    localDirAbs: expandTilde(config.localDir),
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
  return !name || skip.has(name) || name.startsWith('.');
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
