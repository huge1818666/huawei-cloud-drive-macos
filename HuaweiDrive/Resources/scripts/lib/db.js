// 本地数据库 - 跟踪已上传文件状态
import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

import { normalizeMtimeMs } from './runtime.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.join(__dirname, '..', '.hw-drive.db');

let db;

export function initDB() {
  db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS files (
      local_path TEXT PRIMARY KEY,
      remote_id TEXT,
      remote_parent TEXT,
      file_name TEXT,
      size INTEGER,
      sha256 TEXT,
      mtime_ms INTEGER,
      synced_at INTEGER,
      is_dir INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS remote_cache (
      remote_id TEXT PRIMARY KEY,
      file_name TEXT,
      parent_id TEXT,
      mime_type TEXT,
      size INTEGER,
      sha256 TEXT,
      edited_time TEXT,
      is_dir INTEGER DEFAULT 0
    );
  `);
  return db;
}

export function getDB() { return db; }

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
  db.prepare(`INSERT OR REPLACE INTO files (local_path, remote_id, remote_parent, file_name, size, sha256, mtime_ms, synced_at, is_dir)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    localPath,
    remoteId,
    remoteParent,
    fileName,
    size,
    hash,
    normalizeMtimeMs(mtimeMs),
    Date.now(),
    isDir ? 1 : 0
  );
}

export function getFile(localPath) {
  return db.prepare('SELECT * FROM files WHERE local_path = ?').get(localPath);
}

export function removeFile(localPath) {
  db.prepare('DELETE FROM files WHERE local_path = ?').run(localPath);
}

export function allFiles() {
  return db.prepare('SELECT * FROM files').all();
}

// 远程文件缓存
export function cacheRemoteFiles(files) {
  const insert = db.prepare(`INSERT OR REPLACE INTO remote_cache 
    (remote_id, file_name, parent_id, mime_type, size, sha256, edited_time, is_dir)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const tx = db.transaction(list => {
    db.exec('DELETE FROM remote_cache');
    for (const f of list) {
      insert.run(f.id, f.fileName, (f.parentFolder || [])[0] || 'root', f.mimeType,
        f.size || 0, f.sha256 || '', f.editedTime || '', f.mimeType === 'application/vnd.huawei-apps.folder' ? 1 : 0);
    }
  });
  tx(files);
}

export function getRemoteFile(remoteId) {
  return db.prepare('SELECT * FROM remote_cache WHERE remote_id = ?').get(remoteId);
}

export function listRemoteDir(parentId) {
  return db.prepare('SELECT * FROM remote_cache WHERE parent_id = ?').all(parentId);
}

export function findRemoteByName(name, parentId) {
  return db.prepare('SELECT * FROM remote_cache WHERE file_name = ? AND parent_id = ?').get(name, parentId);
}
