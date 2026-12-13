import { remoteClipboardMonitor } from '@/services/sync/RemoteClipboardMonitor';
import { clipboardSyncState } from '@/services/sync/SyncState';
import { SyncClipboardClient } from '@/api/clients/SyncClipboardClient';
import { getAPIClient } from '@/services/ClientFactory';

jest.mock('@/api/clients/SyncClipboardClient', () => ({ SyncClipboardClient: class {} }));
jest.mock('native-timer', () => ({ setTimer: jest.fn(), clearTimer: jest.fn() }));
jest.mock('@/services/ClientFactory', () => ({ getAPIClient: jest.fn() }));
jest.mock('@/services/sync/SyncState', () => ({
  clipboardSyncState: { setSyncError: jest.fn(), clearSyncError: jest.fn() },
}));
jest.mock('@/services/ConfigService', () => ({
  configService: {
    getConfig: async () => ({}),
    getActiveServer: async () => ({ type: 'syncclipboard' }),
  },
}));

it('连接异常仍由监听器处理，但启动日志必须记录失败', async () => {
  jest.mocked(getAPIClient).mockResolvedValue(
    Object.assign(new SyncClipboardClient({ baseURL: 'https://a.example' }), {
      subscribeRemoteClipboardChanged: () => () => {},
      connectSignalR: jest.fn().mockRejectedValue(new Error('unauthorized')),
      getClipboard: jest.fn(),
    })
  );
  const info = jest.spyOn(console, 'info').mockImplementation(() => {});
  const error = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await expect(remoteClipboardMonitor.connect()).resolves.toBeUndefined();
    expect(clipboardSyncState.setSyncError).toHaveBeenCalled();
    const events = info.mock.calls.map(([line]) =>
      JSON.parse(String(line).replace('[StartupTiming] ', ''))
    );
    expect(events).toContainEqual(
      expect.objectContaining({ stage: 'remote.connectSignalR', event: 'end', succeeded: false })
    );
  } finally {
    info.mockRestore();
    error.mockRestore();
  }
});

it('窗口能拿到未变化的远端快照，离线后不沿用前一次成功结果', async () => {
  const getClipboard = jest.fn().mockResolvedValue({ type: 'Text', text: 'X', hasData: false });
  jest.mocked(getAPIClient).mockResolvedValue({ getClipboard } as never);
  const changed = jest.fn();
  remoteClipboardMonitor.addCallback(changed);
  try {
    await remoteClipboardMonitor.fetchLatest();
    const capture = remoteClipboardMonitor.snapshots.open();
    await remoteClipboardMonitor.fetchLatest();
    expect(capture.content?.text).toBe('X');
    expect(changed).toHaveBeenCalledTimes(1);
    getClipboard.mockRejectedValueOnce(new Error('offline'));
    await expect(remoteClipboardMonitor.fetchLatest()).rejects.toThrow('offline');
    expect(capture.content).toBeNull();
    capture.close();
  } finally {
    remoteClipboardMonitor.removeCallback(changed);
  }
});

it('推送与拉取顺序不明时跳过快照，切服立即清除快照', async () => {
  let push!: (event: { type: string; text: string; hasData: boolean }) => void;
  const getClipboard = jest.fn().mockResolvedValue({ type: 'Text', text: 'X', hasData: false });
  jest.mocked(getAPIClient).mockResolvedValue(
    Object.assign(new SyncClipboardClient({ baseURL: 'https://a.example' }), {
      subscribeRemoteClipboardChanged: (listener: typeof push) => {
        push = listener;
        return () => {};
      },
      connectSignalR: jest.fn(),
      getClipboard,
    })
  );
  await remoteClipboardMonitor.disconnect();
  const capture = remoteClipboardMonitor.snapshots.open();
  try {
    await remoteClipboardMonitor.connect();
    getClipboard.mockImplementationOnce(async () => {
      push({ type: 'Text', text: 'B', hasData: false });
      return { type: 'Text', text: 'A', hasData: false };
    });
    jest.mocked(clipboardSyncState.clearSyncError).mockClear();
    await expect(remoteClipboardMonitor.fetchLatest()).resolves.toMatchObject({ text: 'A' });
    expect(clipboardSyncState.clearSyncError).toHaveBeenCalledTimes(1);
    expect(capture.content).toBeNull();
    getClipboard.mockImplementationOnce(async () => {
      push({ type: 'Text', text: 'A', hasData: false });
      return { type: 'Text', text: 'C', hasData: false };
    });
    await expect(remoteClipboardMonitor.fetchLatest()).resolves.toMatchObject({ text: 'C' });
    expect(capture.content).toBeNull();
    await remoteClipboardMonitor.fetchLatest();
    expect(capture.content?.text).toBe('X');
    remoteClipboardMonitor.detachClient();
    expect(capture.content).toBeNull();
  } finally {
    capture.close();
    await remoteClipboardMonitor.disconnect();
  }
});
