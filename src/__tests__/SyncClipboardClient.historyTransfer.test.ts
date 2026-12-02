import { requestServiceRuntime } from '@/services/ServiceRuntime';
import { DEFAULT_APP_CONFIG } from '@/types/storage';
import type { ClipboardContent } from '@/types/clipboard';

const mockIsInitialized = jest.fn();

jest.mock('@/services/ServiceRuntime', () => ({ requestServiceRuntime: jest.fn() }));
jest.mock('@/services/history/HistorySyncService', () => ({
  getHistorySyncService: () => ({ isInitialized: mockIsInitialized }),
}));
jest.mock('@/longRunningTask/LongRunningTaskManager', () => ({
  longRunningTaskManager: { refresh: jest.fn() },
}));

jest.mock('@/services/ConfigService', () => ({
  configService: {
    getActiveServer: jest.fn(),
    getConfig: jest.fn(),
  },
}));

jest.mock('@/services/history/HistoryService', () => ({ historyService: { addItem: jest.fn() } }));
jest.mock('@/utils/clipboard/convert', () => ({ clipboardContentToItem: jest.fn() }));
const mockDownload = jest.fn();
const mockEnqueue = jest.fn();
jest.mock('@/services/history/HistoryTransferQueue', () => ({
  getHistoryTransferQueue: () => ({
    executeImmediateUpload: mockEnqueue,
    executeImmediateDownload: mockDownload,
  }),
}));

import { configService } from '@/services/ConfigService';
import {
  downloadForSyncClipboard,
  uploadForSyncClipboard,
} from '@/services/client/SyncClipboardClient';

describe('SyncClipboard attachment transfers', () => {
  const server = { type: 'syncclipboard', url: 'https://sync.example.com' } as const;
  const config = {
    ...DEFAULT_APP_CONFIG,
    servers: [server],
    activeServerIndex: 0,
    enableHistorySync: true,
  };

  const content: ClipboardContent = {
    type: 'Image',
    text: 'demo.png',
    hasData: true,
    fileUri: 'file:///tmp/demo.png',
    fileName: 'demo.png',
    fileSize: 123,
    profileHash: 'abc123',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(configService.getConfig).mockResolvedValue(config);
    mockIsInitialized.mockReturnValue(true);
    mockEnqueue.mockResolvedValue(content);
    mockDownload.mockResolvedValue(content);
  });

  function pauseStartup() {
    mockIsInitialized.mockReturnValue(false);
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    jest.mocked(requestServiceRuntime).mockReturnValue(pending);
    return () => {
      mockIsInitialized.mockReturnValue(true);
      finish();
    };
  }

  it.each(['Text', 'Image', 'File', 'Group'] as const)(
    'waits before uploading an attachment of type %s',
    async (type) => {
      const finish = pauseStartup();
      const attachment = { ...content, type };
      const controller = new AbortController();
      const progress = jest.fn();
      const upload = uploadForSyncClipboard(attachment, server, progress, controller.signal);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(requestServiceRuntime).toHaveBeenCalled();
      expect(mockEnqueue).not.toHaveBeenCalled();
      finish();
      await upload;
      expect(mockEnqueue).toHaveBeenCalledTimes(1);
      expect(mockEnqueue).toHaveBeenCalledWith(attachment, progress, controller.signal);
    }
  );

  it('cancels the waiting upload while runtime initialization continues', async () => {
    const finish = pauseStartup();
    const controller = new AbortController();
    const upload = uploadForSyncClipboard(content, server, undefined, controller.signal);
    await new Promise<void>((resolve) => setImmediate(resolve));
    controller.abort();
    await expect(upload).rejects.toMatchObject({ name: 'AbortError' });
    finish();
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it('does not submit the attachment to a different server selected during startup', async () => {
    const finish = pauseStartup();
    const upload = uploadForSyncClipboard(content, server);
    await new Promise<void>((resolve) => setImmediate(resolve));
    jest.mocked(configService.getConfig).mockResolvedValue({
      ...config,
      servers: [{ ...server, url: 'https://other.example.com' }],
    });
    finish();
    await expect(upload).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it('waits before submitting an immediate attachment download', async () => {
    const finish = pauseStartup();
    const progress = jest.fn();
    const controller = new AbortController();
    const download = downloadForSyncClipboard(content, server, progress, controller.signal);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(mockDownload).not.toHaveBeenCalled();
    finish();
    await expect(download).resolves.toBe(content);
    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(mockDownload).toHaveBeenCalledWith(content, progress, controller.signal);
  });

  it('does not download after cancellation during startup', async () => {
    const finish = pauseStartup();
    const controller = new AbortController();
    const download = downloadForSyncClipboard(content, server, undefined, controller.signal);
    await new Promise<void>((resolve) => setImmediate(resolve));
    controller.abort();
    await expect(download).rejects.toMatchObject({ name: 'AbortError' });
    finish();
    expect(mockDownload).not.toHaveBeenCalled();
  });

  it('does not download from a different server selected during startup', async () => {
    const finish = pauseStartup();
    const download = downloadForSyncClipboard(content, server);
    await new Promise<void>((resolve) => setImmediate(resolve));
    jest
      .mocked(configService.getConfig)
      .mockResolvedValue({ ...config, servers: [{ ...server, url: 'https://other.example.com' }] });
    finish();
    await expect(download).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockDownload).not.toHaveBeenCalled();
  });
});
