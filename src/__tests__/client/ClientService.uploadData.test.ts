import { createClientFromConfig } from '@/services/ClientFactory';
import type { ClipboardContent } from '@/types/clipboard';

jest.mock('@/services/ConfigService', () => ({
  configService: {
    getActiveServer: jest.fn(),
    getConfig: jest.fn(),
  },
}));

jest.mock('@/services/ClientFactory', () => ({
  createClientFromConfig: jest.fn(),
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

describe('ClientService.setRemoteClipboard', () => {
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

  const api = {
    putClipboard: jest.fn(),
    getClipboard: jest.fn(),
    downloadFile: jest.fn(),
    putFile: jest.fn(),
    putContent: jest.fn(),
    getServerTime: jest.fn(),
    getVersion: jest.fn(),
    getServerInfo: jest.fn(),
    testConnection: jest.fn(),
  };
  const signal = new AbortController().signal;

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
    jest.mocked(createClientFromConfig).mockReturnValue(api);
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
      return await uploadForSyncClipboard(content, server, undefined, undefined);
    };

    await expect(oldUploadData()).rejects.toThrow(HistoryAPINotInitializedError);
  });

  it('regression: should not throw HistoryAPINotInitializedError after fix when history sync is disabled', async () => {
    const historyApiError = new HistoryAPINotInitializedError();
    mockUploadForSyncClipboard.mockRejectedValue(historyApiError);
    mockUploadForStorage.mockResolvedValue(undefined);

    mockConfigService.getConfig.mockResolvedValue({ enableHistorySync: false } as never);

    await expect(
      getClientService().setRemoteClipboard(content, undefined, signal, server)
    ).resolves.toBeUndefined();
    expect(mockUploadForStorage).toHaveBeenCalledTimes(1);
    expect(mockUploadForSyncClipboard).not.toHaveBeenCalled();
  });

  it('should use uploadForStorage when server is syncclipboard and history sync is disabled', async () => {
    mockConfigService.getConfig.mockResolvedValue({ enableHistorySync: false } as never);

    await getClientService().setRemoteClipboard(content, undefined, signal, server);

    expect(mockUploadForStorage).toHaveBeenCalledTimes(1);
    expect(createClientFromConfig).toHaveBeenCalledWith(server);
    expect(mockUploadForStorage).toHaveBeenCalledWith(content, api, undefined, signal);
    expect(api.putClipboard).toHaveBeenCalledWith(
      expect.objectContaining({ hash: content.profileHash }),
      signal
    );
    expect(mockUploadForSyncClipboard).not.toHaveBeenCalled();
  });

  it('should use uploadForSyncClipboard when server is syncclipboard and history sync is enabled', async () => {
    mockConfigService.getConfig.mockResolvedValue({ enableHistorySync: true } as never);

    await getClientService().setRemoteClipboard(content, undefined, signal, server);

    expect(mockUploadForSyncClipboard).toHaveBeenCalledTimes(1);
    expect(mockUploadForSyncClipboard).toHaveBeenCalledWith(content, server, undefined, signal);
    expect(mockUploadForStorage).not.toHaveBeenCalled();
  });
  it('附件传输期间取消后，ClientService 跳过最后一次记录发布', async () => {
    const controller = new AbortController();
    mockUploadForStorage.mockImplementationOnce(async () => controller.abort());
    await expect(
      getClientService().setRemoteClipboard(content, undefined, controller.signal, {
        type: 'webdav',
        url: 'https://a.example',
      })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(api.putClipboard).not.toHaveBeenCalled();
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

  const server = { type: 'syncclipboard', url: 'https://sync.example.com' } as const;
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
      return await downloadForSyncClipboard(remoteContent, server, undefined, undefined);
    };

    await expect(oldDownloadData()).rejects.toThrow(HistoryAPINotInitializedError);
  });

  it('regression: should not throw HistoryAPINotInitializedError after fix when history sync is disabled', async () => {
    const historyApiError = new HistoryAPINotInitializedError();
    mockDownloadForSyncClipboard.mockRejectedValue(historyApiError);
    mockDownloadForStorage.mockResolvedValue(downloadedContent);

    mockConfigService.getActiveServer.mockResolvedValue(server);
    mockConfigService.getConfig.mockResolvedValue({ enableHistorySync: false } as never);

    await expect(getClientService().downloadData(remoteContent)).resolves.toEqual(
      downloadedContent
    );
    expect(mockDownloadForStorage).toHaveBeenCalledTimes(1);
    expect(mockDownloadForSyncClipboard).not.toHaveBeenCalled();
  });

  it('should use downloadForStorage when server is syncclipboard and history sync is disabled', async () => {
    mockConfigService.getActiveServer.mockResolvedValue(server);
    mockConfigService.getConfig.mockResolvedValue({ enableHistorySync: false } as never);

    await getClientService().downloadData(remoteContent);

    expect(mockDownloadForStorage).toHaveBeenCalledTimes(1);
    expect(mockDownloadForStorage).toHaveBeenCalledWith(remoteContent, undefined, undefined);
    expect(mockDownloadForSyncClipboard).not.toHaveBeenCalled();
  });

  it('should use downloadForSyncClipboard when server is syncclipboard and history sync is enabled', async () => {
    mockConfigService.getActiveServer.mockResolvedValue(server);
    mockConfigService.getConfig.mockResolvedValue({ enableHistorySync: true } as never);

    await getClientService().downloadData(remoteContent);

    expect(mockDownloadForSyncClipboard).toHaveBeenCalledTimes(1);
    expect(mockDownloadForSyncClipboard).toHaveBeenCalledWith(
      remoteContent,
      server,
      undefined,
      undefined
    );
    expect(mockDownloadForStorage).not.toHaveBeenCalled();
  });
});
