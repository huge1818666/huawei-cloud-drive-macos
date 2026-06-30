// Local state store - tracks uploaded files without native dependencies.
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { normalizeMtimeMs } from './runtime.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STATE_PATH = path.join(__dirname, '..', '.hw-drive-state.json');

let state;

function emptyState() {
  return { files: {}, remote_cache: {} };
}

function ensureState() {
  if (!state) initDB();
  return state;
}

function persist() {
  const current = ensureState();
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  const tempPath = `${STATE_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(current, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tempPath, STATE_PATH);
  try { fs.chmodSync(STATE_PATH, 0o600); } catch {}
}

export function initDB() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    state = {
      files: parsed && typeof parsed.files === 'object' && parsed.files ? parsed.files : {},
      remote_cache: parsed && typeof parsed.remote_cache === 'object' && parsed.remote_cache ? parsed.remote_cache : {},
    };
  } catch {
    state = emptyState();
    persist();
  }
  return state;
}

export function getDB() { return ensureState(); }

export function sha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', d => hash.update(d));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

export function upsertFile(localPath, remoteId, remoteParent, fileName, size, hash, mtimeMs, isDir = false) {
  const current = ensureState();
  current.files[localPath] = {
    local_path: localPath,
    remote_id: remoteId,
    remote_parent: remoteParent,
    file_name: fileName,
    size,
    sha256: hash,
    mtime_ms: normalizeMtimeMs(mtimeMs),
    synced_at: Date.now(),
    is_dir: isDir ? 1 : 0,
  };
  persist();
}

export function getFile(localPath) {
  return ensureState().files[localPath];
}

export function getFileByRemoteId(remoteId) {
  return Object.values(ensureState().files).find(file => file.remote_id === remoteId);
}

export function removeFile(localPath) {
  const current = ensureState();
  delete current.files[localPath];
  persist();
}

export function removeFilesUnder(localDir) {
  const current = ensureState();
  const normalized = path.resolve(localDir);
  for (const localPath of Object.keys(current.files)) {
    const relative = path.relative(normalized, path.resolve(localPath));
    if (relative === '' || (!!relative && !relative.startsWith('..') && !path.isAbsolute(relative))) {
      delete current.files[localPath];
    }
  }
  persist();
}

export function allFiles() {
  return Object.values(ensureState().files);
}

export function cacheRemoteFiles(files) {
  const current = ensureState();
  current.remote_cache = {};
  for (const f of files) {
    current.remote_cache[f.id] = {
      remote_id: f.id,
      file_name: f.fileName,
      parent_id: (f.parentFolder || [])[0] || 'root',
      mime_type: f.mimeType,
      size: f.size || 0,
      sha256: f.sha256 || '',
      edited_time: f.editedTime || '',
      is_dir: f.mimeType === 'application/vnd.huawei-apps.folder' ? 1 : 0,
    };
  }
  persist();
}

export function getRemoteFile(remoteId) {
  return ensureState().remote_cache[remoteId];
}

export function listRemoteDir(parentId) {
  return Object.values(ensureState().remote_cache).filter(file => file.parent_id === parentId);
}

export function findRemoteByName(name, parentId) {
  return Object.values(ensureState().remote_cache)
    .find(file => file.file_name === name && file.parent_id === parentId);
}
