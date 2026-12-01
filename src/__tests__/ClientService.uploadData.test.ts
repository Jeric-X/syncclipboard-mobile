import { waitForHistoryUpload } from '@/services/history/historySyncReadiness';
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

jest.mock('@/services/ClientFactory', () => ({
  getAPIClient: jest.fn(),
}));

jest.mock('@/services/client/StorageClient', () => ({
  downloadForStorage: jest.fn(),
  uploadForStorage: jest.fn(),
}));

jest.mock('@/services/client/SyncClipboardClient', () => ({
  downloadForSyncClipboard: jest.fn(),
  uploadForSyncClipboard: jest.fn(),
}));

import { getClientService } from '@/services/client/ClientService';
import { configService } from '@/services/ConfigService';
import { HistoryAPINotInitializedError } from '@/errors';
import { downloadForStorage } from '@/services/client/StorageClient';
import { uploadForStorage } from '@/services/client/StorageClient';
import { downloadForSyncClipboard } from '@/services/client/SyncClipboardClient';
import { uploadForSyncClipboard } from '@/services/client/SyncClipboardClient';

describe('ClientService.uploadData', () => {
  const mockConfigService = configService as jest.Mocked<typeof configService>;
  const mockDownloadForStorage = downloadForStorage as jest.MockedFunction<
    typeof downloadForStorage
  >;
  const mockUploadForStorage = uploadForStorage as jest.MockedFunction<typeof uploadForStorage>;
  const mockDownloadForSyncClipboard = downloadForSyncClipboard as jest.MockedFunction<
    typeof downloadForSyncClipboard
  >;
  const mockUploadForSyncClipboard = uploadForSyncClipboard as jest.MockedFunction<
    typeof uploadForSyncClipboard
  >;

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
    mockConfigService.getActiveServer.mockResolvedValue(server);
    mockConfigService.getConfig.mockResolvedValue(config);
    getClientService().setHistoryUploadReadiness(waitForHistoryUpload);
    mockIsInitialized.mockReturnValue(true);
    mockDownloadForStorage.mockResolvedValue(content);
    mockUploadForStorage.mockResolvedValue(undefined);
    mockDownloadForSyncClipboard.mockResolvedValue(content);
    mockUploadForSyncClipboard.mockResolvedValue(content);
  });

  it('regression: old logic would throw HistoryAPINotInitializedError when history sync is disabled', async () => {
    const historyApiError = new HistoryAPINotInitializedError();
    mockUploadForSyncClipboard.mockRejectedValue(historyApiError);

    // Simulate pre-fix behavior in ClientService.uploadData:
    // if (server.type === 'syncclipboard') return uploadForSyncClipboard(...)
    const oldUploadData = async () => {
      return await uploadForSyncClipboard(content, undefined, undefined);
    };

    await expect(oldUploadData()).rejects.toThrow(HistoryAPINotInitializedError);
  });

  it('regression: should not throw HistoryAPINotInitializedError after fix when history sync is disabled', async () => {
    const historyApiError = new HistoryAPINotInitializedError();
    mockUploadForSyncClipboard.mockRejectedValue(historyApiError);
    mockUploadForStorage.mockResolvedValue(undefined);

    mockConfigService.getActiveServer.mockResolvedValue({
      type: 'syncclipboard',
      url: 'https://sync.example.com',
    });
    mockConfigService.getConfig.mockResolvedValue({ enableHistorySync: false } as never);

    await expect(getClientService().uploadData(content)).resolves.not.toThrow();
    expect(mockUploadForStorage).toHaveBeenCalledTimes(1);
    expect(mockUploadForSyncClipboard).not.toHaveBeenCalled();
  });

  it('should use uploadForStorage when server is syncclipboard and history sync is disabled', async () => {
    mockConfigService.getActiveServer.mockResolvedValue({
      type: 'syncclipboard',
      url: 'https://sync.example.com',
    });
    mockConfigService.getConfig.mockResolvedValue({ enableHistorySync: false } as never);

    await getClientService().uploadData(content);

    expect(mockUploadForStorage).toHaveBeenCalledTimes(1);
    expect(mockUploadForStorage).toHaveBeenCalledWith(content, undefined, undefined);
    expect(mockUploadForSyncClipboard).not.toHaveBeenCalled();
  });

  it('should use uploadForSyncClipboard when server is syncclipboard and history sync is enabled', async () => {
    await getClientService().uploadData(content);

    expect(mockUploadForSyncClipboard).toHaveBeenCalledTimes(1);
    expect(mockUploadForSyncClipboard).toHaveBeenCalledWith(content, undefined, undefined);
    expect(mockUploadForStorage).not.toHaveBeenCalled();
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
      const upload = getClientService().uploadData(attachment, progress, controller.signal);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(requestServiceRuntime).toHaveBeenCalled();
      expect(mockUploadForSyncClipboard).not.toHaveBeenCalled();
      finish();
      await upload;
      expect(mockUploadForSyncClipboard).toHaveBeenCalledTimes(1);
      expect(mockUploadForSyncClipboard).toHaveBeenCalledWith(
        attachment,
        progress,
        controller.signal
      );
    }
  );

  it('cancels the waiting upload while runtime initialization continues', async () => {
    const finish = pauseStartup();
    const controller = new AbortController();
    const upload = getClientService().uploadData(content, undefined, controller.signal);
    await new Promise<void>((resolve) => setImmediate(resolve));
    controller.abort();
    await expect(upload).rejects.toMatchObject({ name: 'AbortError' });
    finish();
    expect(mockUploadForSyncClipboard).not.toHaveBeenCalled();
  });

  it('does not submit the attachment to a different server selected during startup', async () => {
    const finish = pauseStartup();
    const upload = getClientService().uploadData(content);
    await new Promise<void>((resolve) => setImmediate(resolve));
    mockConfigService.getConfig.mockResolvedValue({
      ...config,
      servers: [{ ...server, url: 'https://other.example.com' }],
    });
    finish();
    await expect(upload).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockUploadForSyncClipboard).not.toHaveBeenCalled();
  });
});

describe('ClientService.downloadData', () => {
  const mockConfigService = configService as jest.Mocked<typeof configService>;
  const mockDownloadForStorage = downloadForStorage as jest.MockedFunction<
    typeof downloadForStorage
  >;
  const mockDownloadForSyncClipboard = downloadForSyncClipboard as jest.MockedFunction<
    typeof downloadForSyncClipboard
  >;

  const remoteContent: ClipboardContent = {
    type: 'Image',
    text: 'remote.png',
    hasData: true,
    fileName: 'remote.png',
    profileHash: 'remote-abc123',
  };

  const downloadedContent: ClipboardContent = {
    ...remoteContent,
    fileUri: 'file:///tmp/remote.png',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockDownloadForStorage.mockResolvedValue(downloadedContent);
    mockDownloadForSyncClipboard.mockResolvedValue(downloadedContent);
  });

  it('regression: old logic would throw HistoryAPINotInitializedError when history sync is disabled', async () => {
    const historyApiError = new HistoryAPINotInitializedError();
    mockDownloadForSyncClipboard.mockRejectedValue(historyApiError);

    // Simulate pre-fix behavior in ClientService.downloadData:
    // if (server.type === 'syncclipboard') return downloadForSyncClipboard(...)
    const oldDownloadData = async () => {
      return await downloadForSyncClipboard(remoteContent, undefined, undefined);
    };

    await expect(oldDownloadData()).rejects.toThrow(HistoryAPINotInitializedError);
  });

  it('regression: should not throw HistoryAPINotInitializedError after fix when history sync is disabled', async () => {
    const historyApiError = new HistoryAPINotInitializedError();
    mockDownloadForSyncClipboard.mockRejectedValue(historyApiError);
    mockDownloadForStorage.mockResolvedValue(downloadedContent);

    mockConfigService.getActiveServer.mockResolvedValue({
      type: 'syncclipboard',
      url: 'https://sync.example.com',
    });
    mockConfigService.getConfig.mockResolvedValue({ enableHistorySync: false } as never);

    await expect(getClientService().downloadData(remoteContent)).resolves.toEqual(
      downloadedContent
    );
    expect(mockDownloadForStorage).toHaveBeenCalledTimes(1);
    expect(mockDownloadForSyncClipboard).not.toHaveBeenCalled();
  });

  it('should use downloadForStorage when server is syncclipboard and history sync is disabled', async () => {
    mockConfigService.getActiveServer.mockResolvedValue({
      type: 'syncclipboard',
      url: 'https://sync.example.com',
    });
    mockConfigService.getConfig.mockResolvedValue({ enableHistorySync: false } as never);

    await getClientService().downloadData(remoteContent);

    expect(mockDownloadForStorage).toHaveBeenCalledTimes(1);
    expect(mockDownloadForStorage).toHaveBeenCalledWith(remoteContent, undefined, undefined);
    expect(mockDownloadForSyncClipboard).not.toHaveBeenCalled();
  });

  it('should use downloadForSyncClipboard when server is syncclipboard and history sync is enabled', async () => {
    mockConfigService.getActiveServer.mockResolvedValue({
      type: 'syncclipboard',
      url: 'https://sync.example.com',
    });
    mockConfigService.getConfig.mockResolvedValue({ enableHistorySync: true } as never);

    await getClientService().downloadData(remoteContent);

    expect(mockDownloadForSyncClipboard).toHaveBeenCalledTimes(1);
    expect(mockDownloadForSyncClipboard).toHaveBeenCalledWith(remoteContent, undefined, undefined);
    expect(mockDownloadForStorage).not.toHaveBeenCalled();
  });
});
