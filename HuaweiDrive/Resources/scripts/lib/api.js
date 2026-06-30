// 华为云盘 Drive Kit API 封装
import https from 'https';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { escapeQueryValue, toRemoteName } from './runtime.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '..');

const CREDENTIALS_FILE = path.join(DATA_DIR, 'credentials.json');
const CREDENTIALS = loadCredentials();
const CLIENT_ID = credentialValue('clientId', 'HUAWEI_DRIVE_CLIENT_ID', '116330451');
const REDIRECT_URI = credentialValue('redirectUri', 'HUAWEI_DRIVE_REDIRECT_URI', 'https://gitee.com/sunshinewithmoonlight/huaweicloud');
const SCOPE = credentialValue('scope', 'HUAWEI_DRIVE_SCOPE', 'openid+profile+https://www.huawei.com/auth/drive+https://www.huawei.com/auth/drive.file');
const HOST = 'driveapis.cloud.huawei.com.cn';
const TOKEN_FILE = path.join(DATA_DIR, 'ACCESS_TOKEN.DATA');
const MAX_CHUNK = 10 * 1024 * 1024; // 10MB 分片（平衡内存和往返次数）

// 上传接口对长连接复用比较敏感，关闭 keepAlive 可避免复用空闲 TLS socket 时的 EPIPE。
const agent = new https.Agent({ keepAlive: false, maxSockets: 10 });
const MAX_RETRY = 3;
const RETRY_DELAY = 3000;
const REQUEST_TIMEOUT_MS = 30_000;
const UPLOAD_CONFIRM_RETRIES = 10;
const TOKEN_EXPIRY_SKEW_MS = 5 * 60 * 1000;

let accessToken = '';
let refreshToken = '';
let tokenExpiresAt = 0;
let refreshPromise = null;

export class ReauthRequiredError extends Error {
  constructor(message, cause = null) {
    super(message);
    this.name = 'ReauthRequiredError';
    this.needsReauth = true;
    if (cause) this.cause = cause;
  }
}

export function isReauthRequiredError(err) {
  return Boolean(err?.needsReauth);
}

// --- HTTP helpers ---

function loadCredentials() {
  try {
    return JSON.parse(fs.readFileSync(CREDENTIALS_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function credentialValue(configKey, envKey, fallback = '') {
  return process.env[envKey] || CREDENTIALS[configKey] || fallback;
}

function clientSecret() {
  const value = credentialValue('clientSecret', 'HUAWEI_DRIVE_CLIENT_SECRET');
  if (!value) {
    throw new Error(`缺少华为 OAuth client secret。请设置环境变量 HUAWEI_DRIVE_CLIENT_SECRET，或在 ${CREDENTIALS_FILE} 写入 {"clientSecret":"..."}`);
  }
  return value;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function retryDelay(attempt) {
  return RETRY_DELAY * Math.pow(2, attempt);
}

function isRetryableStatus(statusCode) {
  return statusCode === 408 || statusCode === 429 || statusCode >= 500;
}

function isRetryableError(err) {
  return err?.code === 'ECONNRESET'
    || err?.code === 'ETIMEDOUT'
    || err?.code === 'EPIPE'
    || err?.code === 'ENOTFOUND'
    || err?.message === '请求超时';
}

async function request(options, body = null) {
  let lastError;
  for (let attempt = 0; attempt <= MAX_RETRY; attempt++) {
    try {
      const res = await requestOnce(options, body);
      if (attempt < MAX_RETRY && isRetryableStatus(res.statusCode)) {
        await sleep(retryDelay(attempt));
        continue;
      }
      return res;
    } catch (err) {
      lastError = err;
      if (attempt >= MAX_RETRY || !isRetryableError(err)) throw err;
      await sleep(retryDelay(attempt));
    }
  }
  throw lastError;
}

function requestOnce(options, body = null) {
  return new Promise((resolve, reject) => {
    const requestOptions = { ...options, agent: options.agent ?? agent };
    let settled = false;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    const onSocketError = err => settle(reject, err);

    const req = https.request(requestOptions, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let data;
        try { data = JSON.parse(raw); } catch { data = raw; }
        settle(resolve, { statusCode: res.statusCode, headers: res.headers, data });
      });
      res.on('error', err => settle(reject, err));
    });
    req.on('socket', socket => {
      socket.on('error', onSocketError);
    });
    req.on('error', err => settle(reject, err));
    req.setTimeout(REQUEST_TIMEOUT_MS, () => {
      req.destroy(new Error('请求超时'));
    });
    try {
      if (body) {
        req.end(body);
      } else {
        req.end();
      }
    } catch (err) {
      req.destroy();
      settle(reject, err);
    }
  });
}

async function apiGet(apiPath) {
  const res = await authedRequest(token => ({
    hostname: HOST,
    path: apiPath,
    headers: { Accept: 'application/json', Authorization: 'Bearer ' + token }
  }));
  assertSuccess(res);
  return res;
}

async function apiPost(apiPath, jsonBody) {
  const body = typeof jsonBody === 'string' ? jsonBody : JSON.stringify(jsonBody);
  const res = await authedRequest(token => ({
    hostname: HOST, port: 443, path: apiPath, method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body, 'utf8'),
      Authorization: 'Bearer ' + token
    }
  }), body);
  assertSuccess(res);
  return res;
}

function assertSuccess(res) {
  if (res.statusCode < 200 || res.statusCode >= 300 || res.data?.error) {
    throw createApiError(res.statusCode, res.data);
  }
}

function parseResponseBody(raw) {
  const content = Buffer.concat(raw).toString('utf8');
  try { return JSON.parse(content); } catch { return content; }
}

function tokenExpiresAtFrom(tokenData, fallbackNow = Date.now()) {
  const obtainedAt = Number(tokenData?.obtained_at) || fallbackNow;
  const expiresInSeconds = Number(tokenData?.expires_in);
  const expiresInMs = Number.isFinite(expiresInSeconds) && expiresInSeconds > 0
    ? expiresInSeconds * 1000
    : 3600 * 1000;
  return obtainedAt + Math.max(0, expiresInMs - TOKEN_EXPIRY_SKEW_MS);
}

function normalizeTokenData(tokenData, obtainedAt = Date.now()) {
  return { ...tokenData, obtained_at: obtainedAt };
}

function applyTokenData(tokenData) {
  accessToken = tokenData?.access_token || '';
  refreshToken = tokenData?.refresh_token || refreshToken || '';
  tokenExpiresAt = tokenExpiresAtFrom(tokenData);
}

function saveToken(tokenData) {
  const normalized = normalizeTokenData(tokenData);
  fs.writeFileSync(TOKEN_FILE, JSON.stringify(normalized), { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(TOKEN_FILE, 0o600); } catch {}
  applyTokenData(normalized);
  return normalized;
}

async function authedRequest(optionsFactory, body = null) {
  await ensureFreshToken();
  let res = await request(optionsFactory(accessToken), body);
  if (isAuthExpiredResponse(res)) {
    await ensureFreshToken(true);
    res = await request(optionsFactory(accessToken), body);
  }
  if (isAuthExpiredResponse(res)) {
    throw new ReauthRequiredError(humanizeError(res.statusCode, res.data));
  }
  return res;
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
    client_id: CLIENT_ID, client_secret: clientSecret(),
    redirect_uri: REDIRECT_URI
  }).toString();
  const res = await request({
    hostname: 'oauth-login.cloud.huawei.com', port: 443,
    path: '/oauth2/v3/token', method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) }
  }, body);
  assertSuccess(res);
  saveToken(res.data);
  return res.data;
}

async function refreshAccessToken() {
  if (!refreshToken) {
    throw new ReauthRequiredError('缺少 refresh_token，请重新授权');
  }
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: CLIENT_ID, client_secret: clientSecret(),
    refresh_token: refreshToken
  }).toString();
  const res = await request({
    hostname: 'oauth-login.cloud.huawei.com', port: 443,
    path: '/oauth2/v3/token', method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) }
  }, body);
  if (res.statusCode < 200 || res.statusCode >= 300 || res.data?.error) {
    if ((res.statusCode >= 400 && res.statusCode < 500) || res.data?.error) {
      throw new ReauthRequiredError(tokenRefreshErrorMessage(res), createApiError(res.statusCode, res.data));
    }
    assertSuccess(res);
  }
  if (!res.data.refresh_token) res.data.refresh_token = refreshToken;
  saveToken(res.data);
}

function tokenRefreshErrorMessage(res) {
  const data = res?.data || {};
  const message = data.error_description || data.error || data.message || '';
  const suffix = truncateErrorText(message);
  return suffix ? `登录已失效，请重新授权: ${suffix}` : '登录已失效，请重新授权';
}

export async function ensureFreshToken(force = false) {
  if (!force && accessToken && Date.now() < tokenExpiresAt) return;
  if (!refreshPromise) {
    refreshPromise = refreshAccessToken().finally(() => {
      refreshPromise = null;
    });
  }
  await refreshPromise;
}

export async function ensureAuth() {
  if (!fs.existsSync(TOKEN_FILE)) return false;
  let saved;
  try {
    saved = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8'));
  } catch {
    return false;
  }
  if (saved.error) return false;
  applyTokenData(saved);
  if (!refreshToken) return false;
  await ensureFreshToken(true);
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
  let lastError;
  for (let attempt = 0; attempt <= MAX_RETRY; attempt++) {
    try {
      await ensureFreshToken();
      return await downloadFileOnce(fileId, destPath, onProgress);
    } catch (err) {
      lastError = err;
      if (isReauthRequiredError(err)) {
        await ensureFreshToken(true);
        continue;
      }
      const retryable = err.retryable || isRetryableError(err);
      if (attempt >= MAX_RETRY || !retryable) throw err;
      await sleep(retryDelay(attempt));
    }
  }
  throw lastError;
}

function downloadFileOnce(fileId, destPath, onProgress = null) {
  return new Promise((resolve, reject) => {
    const tempPath = `${destPath}.download-${process.pid}-${Date.now()}.tmp`;
    let settled = false;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    const cleanup = () => {
      try { fs.unlinkSync(tempPath); } catch {}
    };

    const req = https.get({
      hostname: HOST,
      path: `/drive/v1/files/${fileId}?form=content`,
      agent,
      headers: { Accept: 'application/json', Authorization: 'Bearer ' + accessToken }
    }, res => {
      if (res.statusCode < 200 || res.statusCode >= 300) {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const responseBody = parseResponseBody(chunks);
          const err = createApiError(res.statusCode, responseBody);
          err.statusCode = res.statusCode;
          err.retryable = isRetryableStatus(res.statusCode);
          settle(reject, err);
        });
        res.on('error', err => settle(reject, err));
        return;
      }

      const totalSize = parseInt(res.headers['content-length'] || '0', 10);
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      const ws = fs.createWriteStream(tempPath);
      let received = 0;
      res.on('data', c => {
        received += c.length;
        if (onProgress && totalSize > 0) onProgress(received, totalSize);
      });
      res.pipe(ws);
      ws.on('finish', () => {
        fs.rename(tempPath, destPath, err => {
          if (err) {
            cleanup();
            settle(reject, err);
          } else {
            settle(resolve, destPath);
          }
        });
      });
      ws.on('error', err => {
        cleanup();
        settle(reject, err);
      });
      res.on('error', err => {
        ws.destroy();
        cleanup();
        settle(reject, err);
      });
    });
    req.on('error', err => {
      cleanup();
      settle(reject, err);
    });
    req.setTimeout(REQUEST_TIMEOUT_MS, () => {
      req.destroy(new Error('请求超时'));
    });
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
    const initRes = await uploadChunkWithAuthRetry(uploadUrl, JSON.stringify({ fileName, parentFolder: [parentId] }),
      0, total, total, contentType, true);
    if (!initRes.headers.location) throw new Error(humanizeError(initRes.statusCode || 0, initRes.data));
    uploadUrl = initRes.headers.location;
  } else {
    // 新文件：创建上传会话
    const meta = JSON.stringify({ fileName, parentFolder: [parentId] });
    const res = await authedRequest(token => ({
      hostname: HOST, port: 443,
      path: '/upload/drive/v1/files?uploadType=resume', method: 'POST',
      headers: {
        'Content-Type': 'application/json;charset=UTF-8',
        'Content-Length': Buffer.byteLength(meta, 'utf8'),
        'X-Upload-Content-Type': contentType,
        'X-Upload-Content-Length': total,
        Authorization: 'Bearer ' + token
      }
    }), meta);
    if (res.data?.error) throw createApiError(res.statusCode, res.data);
    if (!res.headers.location) throw new Error('创建上传会话失败：服务器未返回上传地址');
    uploadUrl = res.headers.location;
  }

  // 流式分片上传
  let start = 0;
  if (onProgress) onProgress(0, total);
  while (true) {
    const end = Math.min(start + MAX_CHUNK, total);
    const chunk = await readChunk(localPath, start, end - start);
    let res;
    try {
      res = await uploadChunkWithAuthRetry(uploadUrl, chunk, start, end, total, contentType, false);
    } catch (err) {
      if (end >= total) {
        const confirmed = await waitForUploadedFile({
          parentId,
          fileName,
          total,
          existingFileId,
          allowNameSizeFallback: !existingFileId,
        });
        if (confirmed) return confirmed;
      }
      throw err;
    }
    if (onProgress) onProgress(end, total);
    if (res.statusCode === 200) return res.data; // 完成
    if (res.statusCode === 308) {
      if (end >= total) {
        // 所有字节已传完但返回308，重发最后一个chunk确认
        for (let retry = 0; retry < 3; retry++) {
          await sleep(500 * (retry + 1));
          const finalRes = await uploadChunkWithAuthRetry(uploadUrl, chunk, start, end, total, contentType, false);
          if (finalRes.statusCode === 200) return finalRes.data;
          if (finalRes.statusCode !== 308) {
            const confirmed = await waitForUploadedFile({
              parentId,
              fileName,
              total,
              existingFileId,
              allowNameSizeFallback: !existingFileId,
            });
            if (confirmed) return confirmed;
            throw new Error(humanizeError(finalRes.statusCode, finalRes.data));
          }
        }
        const confirmed = await waitForUploadedFile({
          parentId,
          fileName,
          total,
          existingFileId,
          allowNameSizeFallback: !existingFileId,
        });
        if (confirmed) return confirmed;
        throw new Error('上传确认超时，将在下次同步时自动重试');
      }
      start = end;
      continue;
    }
    throw new Error(humanizeError(res.statusCode, res.data));
  }
}

async function waitForUploadedFile({ parentId, fileName, total, existingFileId = null, allowNameSizeFallback = true }) {
  for (let attempt = 0; attempt < UPLOAD_CONFIRM_RETRIES; attempt++) {
    await sleep(Math.min(5000, 500 * Math.pow(2, attempt)));
    try {
      const res = await listFiles(`'${parentId}' in parentFolder and fileName='${escapeQueryValue(fileName)}'`);
      const candidate = res.files?.find(file => {
        if (file.mimeType === 'application/vnd.huawei-apps.folder') return false;
        if (existingFileId && file.id !== existingFileId) return false;
        if (!allowNameSizeFallback) return false;
        return Number(file.size || 0) === total;
      });
      if (candidate) return candidate;
    } catch (err) {
      if (!isRetryableError(err)) throw err;
    }
  }
  return null;
}

function truncateErrorText(value, maxLength = 240) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (text.length <= maxLength) return text;
  return text.slice(0, maxLength - 1) + '…';
}

function appendRawErrorDetails(message, { statusCode, apiCode, apiMsg }) {
  const details = [];
  if (statusCode) details.push(`HTTP ${statusCode}`);
  if (apiCode) details.push(`API ${apiCode}`);
  const cleanApiMsg = truncateErrorText(apiMsg);
  if (cleanApiMsg && cleanApiMsg !== message) details.push(cleanApiMsg);
  return details.length > 0 ? `${message}（${details.join('；')}）` : message;
}

// 把华为 API 错误翻译成人话，同时保留 HTTP/API 原始细节用于排障。
export function humanizeError(statusOrData, data) {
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
  const apiMsg = (details[0]?.message)
    || errObj.message
    || errObj.desc
    || (typeof errData === 'string' ? errData : '');
  const rawDetails = { statusCode, apiCode, apiMsg };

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
  if (apiCode && apiCodeMap[apiCode]) return appendRawErrorDetails(apiCodeMap[apiCode], rawDetails);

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
  if (statusCode && httpMap[statusCode]) return appendRawErrorDetails(httpMap[statusCode], rawDetails);

  // 兜底：如果有 apiMsg 就用，否则给个通用提示
  if (apiMsg) return appendRawErrorDetails(truncateErrorText(apiMsg), rawDetails);
  if (statusCode) return appendRawErrorDetails(`操作失败（错误码 ${statusCode}）`, rawDetails);
  return '操作失败，请稍后重试';
}

function responseApiCode(data) {
  const errObj = data?.error || data || {};
  const details = errObj.errorDetail || errObj.errorDetails || [];
  return String((details[0]?.errorCode) || errObj.errorCode || errObj.code || '');
}

function isAuthExpiredResponse(res) {
  return res?.statusCode === 401 || responseApiCode(res?.data) === '21000401';
}

function createApiError(statusCode, data) {
  const message = humanizeError(statusCode, data);
  if (statusCode === 401 || responseApiCode(data) === '21000401') {
    return new ReauthRequiredError(message);
  }
  const err = new Error(message);
  err.statusCode = statusCode;
  err.apiCode = responseApiCode(data);
  return err;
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

async function uploadChunkWithAuthRetry(url, body, start, end, total, contentType, isInit) {
  await ensureFreshToken();
  let res = await _uploadChunk(url, body, start, end, total, contentType, isInit);
  if (isAuthExpiredResponse(res)) {
    await ensureFreshToken(true);
    res = await _uploadChunk(url, body, start, end, total, contentType, isInit);
  }
  if (isAuthExpiredResponse(res)) {
    throw new ReauthRequiredError(humanizeError(res.statusCode, res.data));
  }
  return res;
}

// 删除文件
export async function deleteFile(fileId) {
  const res = await authedRequest(token => ({
    hostname: HOST, port: 443,
    path: `/drive/v1/files/${fileId}`,
    method: 'DELETE',
    headers: { Authorization: 'Bearer ' + token }
  }));
  assertSuccess(res);
  return res.data;
}

// 重命名文件或文件夹
export async function renameFile(fileId, newName) {
  const body = JSON.stringify({ fileName: toRemoteName(newName) });
  const res = await authedRequest(token => ({
    hostname: HOST, port: 443,
    path: `/drive/v1/files/${fileId}?fields=*`,
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body, 'utf8'),
      Authorization: 'Bearer ' + token
    }
  }), body);
  assertSuccess(res);
  return res.data;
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

export const __test = {
  tokenExpiresAtFrom,
  normalizeTokenData,
  responseApiCode,
};
