import { AxiosError, type AxiosAdapter } from 'axios';
import { logErrorDetails } from '@/utils/logErrorDetails';
import { SyncClipboardClient } from '@/api/clients/SyncClipboardClient';

class TestClient extends SyncClipboardClient {
  constructor(adapter: AxiosAdapter) {
    super({
      baseURL: 'https://private-marker.example',
      headers: { Authorization: 'private-marker-token' },
    });
    this.client.defaults.adapter = adapter;
  }
}

it('上传请求保留原文，成功与失败日志都只包含操作和状态', async () => {
  const output = jest.spyOn(console, 'log').mockImplementation(() => {});
  const failures = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const profile = {
      type: 'Text' as const,
      text: 'private-marker-otp',
      hash: 'private-marker-digest',
      hasData: false,
    };
    let status = 200;
    const client = new TestClient(async (config) => {
      expect(JSON.parse(config.data)).toEqual(profile);
      expect(config.headers.Authorization).toBe('private-marker-token');
      const response = {
        config,
        status,
        statusText: '',
        headers: {},
        data: { message: 'private-marker-response' },
      };
      if (status >= 400) {
        throw new AxiosError(
          'private-marker-error',
          'ERR_BAD_RESPONSE',
          config,
          undefined,
          response
        );
      }
      return response;
    });

    await client.putClipboard(profile);
    status = 403;
    await expect(client.putClipboard(profile)).rejects.toMatchObject({ statusCode: 403 });
    status = 500;
    await expect(client.putClipboard(profile)).rejects.toThrow('private-marker-response');
    const logs = JSON.stringify([...output.mock.calls, ...failures.mock.calls]);
    expect(logs).toContain('Upload successful');
    expect(logs).toContain('500');
    expect(logs).not.toContain('private-marker');
  } finally {
    output.mockRestore();
    failures.mockRestore();
  }
});

it('原生传输和网络失败只输出已知状态和传输错误码', async () => {
  const nativeError = Object.assign(new Error('HTTP 413: private-marker-response'), {
    code: 'ERR_HTTP_ERROR',
  });
  expect(logErrorDetails(nativeError)).toBe('status=413');
  const wrapped = Object.assign(new Error('private-marker-wrapper'), {
    originalError: nativeError,
  });
  expect(logErrorDetails(wrapped)).toBe('status=413');
  const aborted = Object.assign(new Error('private-marker-cancellation'), { name: 'AbortError' });
  expect(logErrorDetails(aborted)).toBe('code=ERR_CANCELED');
  const missing = Object.assign(new Error('private-marker-path'), { code: 'ERR_FILE_NOT_FOUND' });
  expect(logErrorDetails(missing)).toBe('code=ERR_FILE_NOT_FOUND');
  const output = jest.spyOn(console, 'log').mockImplementation(() => {});
  const failures = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const client = new TestClient(async (config) => {
      throw new AxiosError('private-marker-timeout', 'ECONNABORTED', config);
    });
    const profile = { type: 'Text' as const, text: 'private-marker-otp', hash: '', hasData: false };
    await expect(client.putClipboard(profile)).rejects.toThrow('timeout');
    expect(JSON.stringify(failures.mock.calls)).toContain('code=ECONNABORTED');
    expect(JSON.stringify(failures.mock.calls)).not.toContain('private-marker');
  } finally {
    output.mockRestore();
    failures.mockRestore();
  }
});

it.each([
  'ERR_INVALID_PERMISSION',
  'ERR_UNABLE_TO_CREATE',
  'ERR_UNABLE_TO_DELETE',
  'ERR_NO_PERMISSION',
  'ERR_OVERLAY_SHOW',
  'ERR_SHIZUKU_CLIPBOARD_READ',
  'ERR_SHARING_IN_PROGRESS',
  'ERR_SHARING_INVALID_ARGS',
  'ERR_SHARING_FAILED',
])('Android 原生操作失败保留 %s，移除异常消息', (code) => {
  const error = Object.assign(new Error('private-marker-path'), { code });
  expect(logErrorDetails(error)).toBe(`code=${code}`);
});
