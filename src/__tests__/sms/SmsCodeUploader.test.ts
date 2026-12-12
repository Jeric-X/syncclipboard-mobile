import type { ISyncClipboardAPI } from '@/api/clients/APIClient';
import { DEFAULT_APP_CONFIG, type AppConfig } from '@/types/storage';
import { SmsCodeUploader, type SmsCodeUploaderDependencies } from '@/services/sms/SmsCodeUploader';

function createConfig(): AppConfig {
  return {
    ...DEFAULT_APP_CONFIG,
    enableSmsForwarding: true,
    servers: [
      {
        id: 'primary',
        name: 'Primary',
        type: 'syncclipboard',
        url: 'https://example.com/api',
      },
    ],
    activeServerIndex: 0,
  };
}

function createHarness(overrides: Partial<SmsCodeUploaderDependencies> = {}) {
  let now = 1_000;
  const putClipboard = jest.fn(async () => undefined);
  const logs: Array<{ level: string; message: string }> = [];
  const deps: SmsCodeUploaderDependencies = {
    now: jest.fn(() => now++),
    sleep: jest.fn(async (delayMs) => {
      now += delayMs;
    }),
    log: jest.fn((level, message) => logs.push({ level, message })),
    extractVerificationCode: jest.fn(() => '123456'),
    copyToClipboard: jest.fn(async () => undefined),
    loadConfig: jest.fn(async () => createConfig()),
    selectServerForCurrentNetworkOnce: jest.fn(async () => undefined),
    getAPIClient: jest.fn(async () => ({ putClipboard }) as unknown as ISyncClipboardAPI),
    calculateHash: jest.fn(() => 'HASH'),
    updateNotification: jest.fn(),
    notifyUploadSucceeded: jest.fn(),
    ...overrides,
  };
  return { deps, logs, putClipboard, uploader: new SmsCodeUploader(deps) };
}

describe('SmsCodeUploader', () => {
  it('缺少短信正文时跳过上传并记录原因', async () => {
    const h = createHarness();

    const result = await h.uploader.upload(undefined);

    expect(result).toEqual({ status: 'skipped', reason: 'missing-body' });
    expect(h.logs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ message: expect.stringContaining('reason=missing-body') }),
      ])
    );
  });

  it('记录冷启动选服和上传的完整阶段', async () => {
    const h = createHarness();

    const result = await h.uploader.upload({
      from: '+8613800000000',
      body: '您的验证码是 123456',
    });

    expect(result).toEqual({ status: 'uploaded', attempts: 1 });
    expect(h.deps.selectServerForCurrentNetworkOnce).toHaveBeenCalledTimes(1);
    expect(h.putClipboard).toHaveBeenCalledWith({
      type: 'Text',
      text: '123456',
      hash: 'HASH',
      hasData: false,
    });
    const messages = h.logs.map((entry) => entry.message).join('\n');
    expect(messages).toContain('stage=network-preflight');
    expect(messages).toContain('one-shot network server selection completed');
    expect(messages).toContain('stage=client-create');
    expect(messages).toContain('upload attempt=1 succeeded');
    expect(messages).not.toContain('+8613800000000');
    expect(messages).not.toContain('123456');
  });

  it('上传失败时记录 HTTP 状态与阶段，日志中不包含短信、服务端身份或错误原文', async () => {
    const secret = 'private-diagnostic-marker';
    const error = Object.assign(new Error(secret), {
      name: secret,
      code: secret,
      response: { status: 403, data: secret },
    });
    const config = createConfig();
    config.servers[0].id = secret;
    config.servers[0].url = `https://${secret}.example`;
    const h = createHarness({
      loadConfig: async () => config,
      getAPIClient: async () => {
        throw error;
      },
    });

    await h.uploader.upload({ from: secret, body: secret });
    expect(JSON.stringify(h.logs)).toContain('status=403');
    expect(JSON.stringify(h.logs)).not.toContain(secret);
  });

  it('自动选服失败时按上传重试计划重新选服', async () => {
    const error = new Error('native network unavailable');
    const selectServerForCurrentNetworkOnce = jest
      .fn()
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(undefined);
    const h = createHarness({
      selectServerForCurrentNetworkOnce,
    });

    const result = await h.uploader.upload({ from: '10086', body: '验证码 123456' });

    expect(result).toEqual({ status: 'uploaded', attempts: 2 });
    expect(selectServerForCurrentNetworkOnce).toHaveBeenCalledTimes(2);
    expect(h.deps.getAPIClient).toHaveBeenCalledTimes(1);
    expect(h.putClipboard).toHaveBeenCalledTimes(1);
    expect(h.deps.sleep).toHaveBeenCalledWith(3_000);
    expect(h.logs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'warn',
          message: expect.stringContaining('stage=network-preflight'),
        }),
      ])
    );
  });

  it('自动选服持续失败时耗尽重试且不创建客户端', async () => {
    const error = new Error('network unavailable');
    const h = createHarness({
      selectServerForCurrentNetworkOnce: jest.fn(async () => {
        throw error;
      }),
    });

    const result = await h.uploader.upload({ from: '10086', body: '验证码 123456' });

    expect(result).toEqual({
      status: 'failed',
      stage: 'network-preflight',
      error: 'Error: network unavailable',
    });
    expect(h.deps.selectServerForCurrentNetworkOnce).toHaveBeenCalledTimes(6);
    expect(h.deps.getAPIClient).not.toHaveBeenCalled();
    expect(h.putClipboard).not.toHaveBeenCalled();
    expect(h.deps.sleep).toHaveBeenCalledTimes(5);
    expect(h.deps.sleep).toHaveBeenNthCalledWith(1, 3_000);
    expect(h.deps.sleep).toHaveBeenNthCalledWith(2, 10_000);
    expect(h.deps.sleep).toHaveBeenNthCalledWith(3, 10_000);
    expect(h.deps.sleep).toHaveBeenNthCalledWith(4, 10_000);
    expect(h.deps.sleep).toHaveBeenNthCalledWith(5, 10_000);
  });

  it('记录每次上传失败和重试等待', async () => {
    const putClipboard = jest
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }))
      .mockResolvedValueOnce(undefined);
    const h = createHarness({
      getAPIClient: jest.fn(async () => ({ putClipboard }) as unknown as ISyncClipboardAPI),
    });

    const result = await h.uploader.upload({ from: '10086', body: '验证码 123456' });

    expect(result).toEqual({ status: 'uploaded', attempts: 2 });
    expect(h.deps.selectServerForCurrentNetworkOnce).toHaveBeenCalledTimes(2);
    expect(h.deps.getAPIClient).toHaveBeenCalledTimes(2);
    expect(h.deps.sleep).toHaveBeenCalledWith(3_000);
    const messages = h.logs.map((entry) => entry.message).join('\n');
    expect(messages).toContain('attempt=1 failed');
    expect(messages).toContain('code=ETIMEDOUT');
    expect(messages).toContain('retry scheduled delayMs=3000');
    expect(messages).toContain('upload attempt=2 succeeded');
  });

  it('上传成功后的通知失败不会导致重复上传', async () => {
    const h = createHarness({
      notifyUploadSucceeded: jest.fn(() => {
        throw new Error('notification unavailable');
      }),
    });

    const result = await h.uploader.upload({ from: '10086', body: '验证码 123456' });

    expect(result).toEqual({ status: 'uploaded', attempts: 1 });
    expect(h.putClipboard).toHaveBeenCalledTimes(1);
    expect(h.logs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'warn',
          message: expect.stringContaining('success notification failed'),
        }),
      ])
    );
  });
});
