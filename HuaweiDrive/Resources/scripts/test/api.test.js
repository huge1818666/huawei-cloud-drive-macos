import test from 'node:test';
import assert from 'node:assert/strict';

import { ReauthRequiredError, __test, humanizeError, isReauthRequiredError } from '../lib/api.js';

test('humanizeError includes HTTP status and Huawei API details', () => {
  const message = humanizeError(400, {
    error: {
      errorDetail: [{
        errorCode: '22034040',
        message: 'Invalid upload metadata',
      }],
    },
  });

  assert.equal(message, '上传参数错误（HTTP 400；API 22034040；Invalid upload metadata）');
});

test('humanizeError keeps HTTP status for generic API messages', () => {
  const message = humanizeError(400, {
    error: {
      code: 'CUSTOM_CODE',
      message: 'parentFolder is required',
    },
  });

  assert.equal(message, '请求格式错误，请重试（HTTP 400；API CUSTOM_CODE；parentFolder is required）');
});

test('token expiry subtracts a refresh safety window', () => {
  const obtainedAt = 1_000_000;
  const expiresAt = __test.tokenExpiresAtFrom({ obtained_at: obtainedAt, expires_in: 3600 }, 0);

  assert.equal(expiresAt, obtainedAt + 55 * 60 * 1000);
});

test('token normalization stores the obtained timestamp', () => {
  const token = __test.normalizeTokenData({ access_token: 'access', refresh_token: 'refresh' }, 12345);

  assert.equal(token.access_token, 'access');
  assert.equal(token.refresh_token, 'refresh');
  assert.equal(token.obtained_at, 12345);
});

test('Huawei auth-expired API code is extracted from nested error detail', () => {
  const code = __test.responseApiCode({
    error: {
      errorDetail: [{ errorCode: '21000401', message: 'token expired' }],
    },
  });

  assert.equal(code, '21000401');
});

test('ReauthRequiredError is marked for process-level auth handling', () => {
  const err = new ReauthRequiredError('登录已失效，请重新授权');

  assert.equal(isReauthRequiredError(err), true);
});
