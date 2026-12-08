import { DEFAULT_APP_CONFIG } from '@/types/storage';
import { configService } from '@/services/ConfigService';
import { remoteClipboardMonitor } from '@/services/sync/RemoteClipboardMonitor';
import { clipboardSyncState } from '@/services/sync/SyncState';
import { SyncClipboardClient } from '@/api/clients/SyncClipboardClient';
import { getAPIClient } from '@/services/ClientFactory';

jest.mock('@/api/clients/SyncClipboardClient', () => ({ SyncClipboardClient: class {} }));
jest.mock('native-timer', () => ({ setTimer: jest.fn(), clearTimer: jest.fn() }));
jest.mock('@/services/ClientFactory', () => ({ getAPIClient: jest.fn() }));
jest.mock('@/services/sync/SyncState', () => ({
  clipboardSyncState: { setSyncError: jest.fn() },
}));
jest.mock('@/services/ConfigService', () => ({
  configService: {
    getConfig: jest.fn(),
    getActiveServer: async () => ({ type: 'syncclipboard' }),
  },
}));

it('连接异常仍由监听器处理，但启动日志必须记录失败', async () => {
  jest.mocked(configService.getConfig).mockResolvedValue(DEFAULT_APP_CONFIG);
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
