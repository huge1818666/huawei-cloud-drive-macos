// 华为云盘 Drive Kit API 封装
import https from 'https';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { escapeQueryValue, toRemoteName } from './runtime.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '..');

const CLIENT_ID = '116330451';
const CLIENT_SECRET = '1c67650714343f0c661f9ed760acce4a337a3c36f08bce95166920f9a375b6b9';
const REDIRECT_URI = 'https://gitee.com/sunshinewithmoonlight/huaweicloud';
const SCOPE = 'openid+profile+https://www.huawei.com/auth/drive+https://www.huawei.com/auth/drive.file';
const HOST = 'driveapis.cloud.huawei.com.cn';
const TOKEN_FILE = path.join(DATA_DIR, 'ACCESS_TOKEN.DATA');
const MAX_CHUNK = 10 * 1024 * 1024; // 10MB 分片（平衡内存和往返次数）

// 解除 Node.js 默认的连接池限制（默认每个 host 只允许 5 个并发连接）
const agent = new https.Agent({ keepAlive: true, maxSockets: 30, maxFreeSockets: 10 });
const MAX_RETRY = 3;
const RETRY_DELAY = 3000;

let accessToken = '';
let refreshToken = '';

// --- HTTP helpers ---

function request(options, body = null) {
  return new Promise((resolve, reject) => {
    if (!options.agent) options.agent = agent;
    const req = https.request(options, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let data;
        try { data = JSON.parse(raw); } catch { data = raw; }
        resolve({ statusCode: res.statusCode, headers: res.headers, data });
      });
    });
    req.on('error', reject);
    if (body) req.write(typeof body === 'string' ? body : body);
    req.end();
  });
}

function apiGet(apiPath) {
  return request({
    hostname: HOST,
    path: apiPath,
    headers: { Accept: 'application/json', Authorization: 'Bearer ' + accessToken }
  });
}

function apiPost(apiPath, jsonBody) {
  const body = typeof jsonBody === 'string' ? jsonBody : JSON.stringify(jsonBody);
  return request({
    hostname: HOST, port: 443, path: apiPath, method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body, 'utf8'),
      Authorization: 'Bearer ' + accessToken
    }
  }, body);
}

// --- Auth ---

export function getAuthorizeUrl() {
  return 'https://oauth-login.cloud.huawei.com/oauth2/v3/authorize?'
    + 'response_type=code&access_type=offline&state=hw_drive'
    + '&client_id=' + CLIENT_ID
    + '&redirect_uri=' + REDIRECT_URI
    + '&scope=' + SCOPE;
}

export async function exchangeCode(code) {
  const body = new URLSearchParams({
    grant_type: 'authorization_code', code,
    client_id: CLIENT_ID, client_secret: CLIENT_SECRET,
    redirect_uri: REDIRECT_URI
  }).toString();
  const res = await request({
    hostname: 'oauth-login.cloud.huawei.com', port: 443,
    path: '/oauth2/v3/token', method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) }
  }, body);
  if (res.data.error) throw new Error(humanizeError(res.data));
  fs.writeFileSync(TOKEN_FILE, JSON.stringify(res.data), 'utf8');
  accessToken = res.data.access_token;
  refreshToken = res.data.refresh_token;
  return res.data;
}

async function refreshAccessToken() {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: CLIENT_ID, client_secret: CLIENT_SECRET,
    refresh_token: refreshToken
  }).toString();
  const res = await request({
    hostname: 'oauth-login.cloud.huawei.com', port: 443,
    path: '/oauth2/v3/token', method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) }
  }, body);
  if (res.data.error) throw new Error(humanizeError(res.data));
  if (!res.data.refresh_token) res.data.refresh_token = refreshToken;
  fs.writeFileSync(TOKEN_FILE, JSON.stringify(res.data), 'utf8');
  accessToken = res.data.access_token;
  refreshToken = res.data.refresh_token;
}

export async function ensureAuth() {
  if (!fs.existsSync(TOKEN_FILE)) return false;
  const saved = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8'));
  if (saved.error) return false;
  refreshToken = saved.refresh_token;
  await refreshAccessToken();
  return true;
}

// --- Drive API ---

export async function about() {
  const res = await apiGet('/drive/v1/about?fields=*');
  return res.data;
}

// 列出文件，支持分页
export async function listFiles(query = "'root' in parentFolder", cursor = '') {
  let p = `/drive/v1/files?fields=*&pageSize=100`;
  if (query) p += '&queryParam=' + encodeURIComponent(query);
  if (cursor) p += '&cursor=' + cursor;
  const res = await apiGet(p);
  if (res.data.error) throw new Error(humanizeError(res.data));
  return res.data; // { files, nextCursor }
}

// 递归列出所有文件
export async function listAllFiles(query = "'root' in parentFolder") {
  const all = [];
  let cursor = '';
  do {
    const res = await listFiles(query, cursor);
    if (res.files) all.push(...res.files);
    cursor = res.nextCursor || '';
  } while (cursor);
  // 递归子文件夹
  const folders = all.filter(f => f.mimeType === 'application/vnd.huawei-apps.folder');
  for (const folder of folders) {
    const children = await listAllFiles(`'${folder.id}' in parentFolder`);
    all.push(...children);
  }
  return all;
}

// 创建文件夹
export async function createFolder(name, parentId = 'root') {
  const remoteName = toRemoteName(name);
  const res = await apiPost('/drive/v1/files?fields=*', {
    fileName: remoteName,
    mimeType: 'application/vnd.huawei-apps.folder',
    parentFolder: [parentId]
  });
  if (res.data.error) throw new Error(humanizeError(res.data));
  return res.data;
}

// 查找或创建文件夹
export async function findOrCreateFolder(name, parentId = 'root') {
  const remoteName = toRemoteName(name);
  const res = await listFiles(`'${parentId}' in parentFolder and fileName='${escapeQueryValue(remoteName)}'`);
  if (res.files && res.files.length > 0) {
    const folder = res.files.find(f => f.mimeType === 'application/vnd.huawei-apps.folder');
    if (folder) return folder;
  }
  return await createFolder(remoteName, parentId);
}

export async function findFolderByName(parentId, name) {
  const remoteName = toRemoteName(name);
  const res = await listFiles(`'${parentId}' in parentFolder and fileName='${escapeQueryValue(remoteName)}'`);
  return res.files?.find(file => file.mimeType === 'application/vnd.huawei-apps.folder') || null;
}

export async function findFileByName(parentId, name) {
  const remoteName = toRemoteName(name);
  const res = await listFiles(`'${parentId}' in parentFolder and fileName='${escapeQueryValue(remoteName)}'`);
  return res.files?.find(file => file.mimeType !== 'application/vnd.huawei-apps.folder') || null;
}

export async function resolveFolderPath(parts, parentId = 'root') {
  let current = { id: parentId };
  for (const part of parts.filter(Boolean)) {
    const next = await findFolderByName(current.id, part);
    if (!next) return null;
    current = next;
  }
  return current;
}

export async function ensureFolderPath(parts, parentId = 'root') {
  let current = { id: parentId };
  for (const part of parts.filter(Boolean)) {
    current = await findOrCreateFolder(part, current.id);
  }
  return current;
}

// 下载文件（流式写入）
export async function downloadFile(fileId, destPath, onProgress = null) {
  return new Promise((resolve, reject) => {
    const req = https.get({
      hostname: HOST,
      path: `/drive/v1/files/${fileId}?form=content`,
      agent,
      headers: { Accept: 'application/json', Authorization: 'Bearer ' + accessToken }
    }, res => {
      const totalSize = parseInt(res.headers['content-length'] || '0', 10);
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      const ws = fs.createWriteStream(destPath);
      let received = 0;
      res.on('data', c => {
        received += c.length;
        if (onProgress && totalSize > 0) onProgress(received, totalSize);
      });
      res.pipe(ws);
      ws.on('finish', () => resolve(destPath));
      ws.on('error', reject);
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

// 上传文件（断点续传，流式读取）
// onProgress(sent, total) 回调用于报告进度
export async function uploadFile(localPath, parentId, existingFileId = null, onProgress = null) {
  const stat = fs.statSync(localPath);
  const total = stat.size;
  if (total === 0) { console.log('跳过空文件:', localPath); return null; }
  const fileName = toRemoteName(path.basename(localPath));
  const ext = path.extname(localPath).toLowerCase();
  const contentType = MIME_MAP[ext] || 'application/octet-stream';

  let uploadUrl;
  if (existingFileId) {
    // 更新已有文件
    uploadUrl = `https://${HOST}/upload/drive/v1/files/${existingFileId}?uploadType=resume&fields=*`;
    const initRes = await _uploadChunk(uploadUrl, JSON.stringify({ fileName, parentFolder: [parentId] }),
      0, total, total, contentType, true);
    if (!initRes.headers.location) throw new Error(humanizeError(initRes.statusCode || 0, initRes.data));
    uploadUrl = initRes.headers.location;
  } else {
    // 新文件：创建上传会话
    const meta = JSON.stringify({ fileName, parentFolder: [parentId] });
    const res = await request({
      hostname: HOST, port: 443,
      path: '/upload/drive/v1/files?uploadType=resume', method: 'POST',
      headers: {
        'Content-Type': 'application/json;charset=UTF-8',
        'Content-Length': Buffer.byteLength(meta, 'utf8'),
        'X-Upload-Content-Type': contentType,
        'X-Upload-Content-Length': total,
        Authorization: 'Bearer ' + accessToken
      }
    }, meta);
    if (res.data?.error) throw new Error(humanizeError(res.data));
    if (!res.headers.location) throw new Error('创建上传会话失败：服务器未返回上传地址');
    uploadUrl = res.headers.location;
  }

  // 流式分片上传
  let start = 0;
  if (onProgress) onProgress(0, total);
  while (true) {
    const end = Math.min(start + MAX_CHUNK, total);
    const chunk = await readChunk(localPath, start, end - start);
    const res = await _uploadChunk(uploadUrl, chunk, start, end, total, contentType, false);
    if (onProgress) onProgress(end, total);
    if (res.statusCode === 200) return res.data; // 完成
    if (res.statusCode === 308) {
      if (end >= total) {
        // 所有字节已传完但返回308，重发最后一个chunk确认
        for (let retry = 0; retry < 3; retry++) {
          await new Promise(r => setTimeout(r, 300));
          const finalRes = await _uploadChunk(uploadUrl, chunk, start, end, total, contentType, false);
          if (finalRes.statusCode === 200) return finalRes.data;
          if (finalRes.statusCode !== 308) throw new Error(humanizeError(finalRes.statusCode, finalRes.data));
        }
        // 3次重发还是308，尝试重新创建上传会话
        throw new Error('上传确认超时，将在下次同步时自动重试');
      }
      start = end;
      continue;
    }
    throw new Error(humanizeError(res.statusCode, res.data));
  }
}

// 把华为 API 错误翻译成人话
function humanizeError(statusOrData, data) {
  // 支持两种调用方式：humanizeError(statusCode, data) 或 humanizeError(data)
  let statusCode, errData;
  if (typeof statusOrData === 'number') {
    statusCode = statusOrData;
    errData = data;
  } else {
    statusCode = 0;
    errData = statusOrData;
  }

  // 从华为 API 错误体里提取错误码
  const errObj = errData?.error || errData || {};
  const details = errObj.errorDetail || errObj.errorDetails || [];
  const apiCode = (details[0]?.errorCode) || errObj.errorCode || errObj.code || '';
  const apiMsg = (details[0]?.message) || errObj.message || errObj.desc || '';

  // 华为 API 错误码映射
  const apiCodeMap = {
    '22034041': '上传会话已过期，将在下次同步时自动重试',
    '22034001': '文件不存在或已被删除',
    '22034002': '没有权限访问该文件',
    '22034003': '云盘空间不足',
    '22034004': '文件名包含非法字符',
    '22034005': '同名文件已存在',
    '22034040': '上传参数错误',
    '22464932': '同目录下已有同名文件（可能在回收站中）',
  };
  if (apiCode && apiCodeMap[apiCode]) return apiCodeMap[apiCode];

  // HTTP 状态码映射
  const httpMap = {
    400: '请求格式错误，请重试',
    401: '登录已过期，请重新授权',
    403: '没有权限操作该文件',
    404: '文件或目录不存在',
    408: '请求超时，网络可能不稳定',
    410: '上传会话已过期，将在下次同步时自动重试',
    413: '文件太大，超过云盘上传限制',
    429: '请求太频繁，稍后自动重试',
    500: '华为云盘服务器错误，请稍后重试',
    502: '华为云盘服务暂时不可用',
    503: '华为云盘服务维护中，请稍后重试',
  };
  if (statusCode && httpMap[statusCode]) return httpMap[statusCode];

  // 兜底：如果有 apiMsg 就用，否则给个通用提示
  if (apiMsg) return apiMsg;
  if (statusCode) return `操作失败（错误码 ${statusCode}）`;
  return '操作失败，请稍后重试';
}

// 从文件流式读取指定范围
function readChunk(filePath, start, length) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const stream = fs.createReadStream(filePath, { start, end: start + length - 1 });
    stream.on('data', c => chunks.push(c));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

function _uploadChunk(url, body, start, end, total, contentType, isInit) {
  const parsed = new URL(url);
  const headers = isInit ? {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body, 'utf8'),
    'X-Upload-Content-Type': contentType,
    'X-Upload-Content-Length': total,
    Authorization: 'Bearer ' + accessToken
  } : {
    'Content-Type': contentType,
    'Content-Length': body.length,
    'Content-Range': `bytes ${start}-${end - 1}/${total}`,
    Authorization: 'Bearer ' + accessToken
  };
  return request({
    hostname: parsed.hostname, port: 443,
    path: parsed.pathname + parsed.search,
    method: 'PUT', headers
  }, body);
}

// 删除文件
export async function deleteFile(fileId) {
  return request({
    hostname: HOST, port: 443,
    path: `/drive/v1/files/${fileId}`,
    method: 'DELETE',
    headers: { Authorization: 'Bearer ' + accessToken }
  });
}

// 重命名文件或文件夹
export async function renameFile(fileId, newName) {
  const body = JSON.stringify({ fileName: toRemoteName(newName) });
  return request({
    hostname: HOST, port: 443,
    path: `/drive/v1/files/${fileId}?fields=*`,
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body, 'utf8'),
      Authorization: 'Bearer ' + accessToken
    }
  }, body);
}

const MIME_MAP = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.bmp': 'image/bmp',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.avi': 'video/x-msvideo',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.flac': 'audio/flac',
  '.pdf': 'application/pdf', '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.zip': 'application/zip', '.rar': 'application/x-rar-compressed',
  '.7z': 'application/x-7z-compressed', '.gz': 'application/gzip',
  '.txt': 'text/plain', '.csv': 'text/csv', '.json': 'application/json',
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
};
