import type { ClipboardContent } from '@/types/clipboard';

jest.mock('@/services/ConfigService', () => ({
  configService: {
    getActiveServer: jest.fn(),
    getConfig: jest.fn(),
  },
}));

jest.mock('@/services/ClientFactory', () => ({
  createClientFromConfig: () => mockAPI,
}));

jest.mock('@/services/client/StorageClient', () => ({
  downloadForStorage: jest.fn(),
  uploadForStorage: jest.fn(),
}));

jest.mock('@/services/client/SyncClipboardClient', () => ({
  downloadForSyncClipboard: jest.fn(),
  uploadForSyncClipboard: jest.fn(),
}));

import { ClientService } from '@/services/client/ClientService';
import { ClipboardSyncSession } from '@/services/sync/ClipboardSyncSession';
import { configService } from '@/services/ConfigService';
import { HistoryAPINotInitializedError } from '@/errors';
import { downloadForStorage } from '@/services/client/StorageClient';
import { uploadForStorage } from '@/services/client/StorageClient';
import { downloadForSyncClipboard } from '@/services/client/SyncClipboardClient';
import { uploadForSyncClipboard } from '@/services/client/SyncClipboardClient';

const mockAPI = { putClipboard: jest.fn() };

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
      new ClientService(new ClipboardSyncSession(server)).uploadData(content)
    ).resolves.not.toThrow();
    expect(mockUploadForStorage).toHaveBeenCalledTimes(1);
    expect(mockUploadForSyncClipboard).not.toHaveBeenCalled();
  });

  it('切服发生在附件上传期间时，迟到的上传不能发布剪贴板元数据', async () => {
    const session = new ClipboardSyncSession({ type: 'webdav', url: 'https://a.example' });
    mockUploadForStorage.mockImplementationOnce(async () => {
      session.cancel();
    });
    await expect(new ClientService(session).setRemoteClipboard(content)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(mockAPI.putClipboard).not.toHaveBeenCalled();
  });

  it('should use uploadForStorage when server is syncclipboard and history sync is disabled', async () => {
    mockConfigService.getConfig.mockResolvedValue({ enableHistorySync: false } as never);

    await new ClientService(new ClipboardSyncSession(server)).uploadData(content);

    expect(mockUploadForStorage).toHaveBeenCalledTimes(1);
    expect(mockUploadForStorage).toHaveBeenCalledWith(content, mockAPI, undefined, undefined);
    expect(mockUploadForSyncClipboard).not.toHaveBeenCalled();
  });

  it('should use uploadForSyncClipboard when server is syncclipboard and history sync is enabled', async () => {
    mockConfigService.getConfig.mockResolvedValue({ enableHistorySync: true } as never);

    await new ClientService(new ClipboardSyncSession(server)).uploadData(content);

    expect(mockUploadForSyncClipboard).toHaveBeenCalledTimes(1);
    expect(mockUploadForSyncClipboard).toHaveBeenCalledWith(content, server, undefined, undefined);
    expect(mockUploadForStorage).not.toHaveBeenCalled();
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

    mockConfigService.getConfig.mockResolvedValue({ enableHistorySync: false } as never);

    await expect(
      new ClientService(new ClipboardSyncSession(server)).downloadData(remoteContent)
    ).resolves.toEqual(downloadedContent);
    expect(mockDownloadForStorage).toHaveBeenCalledTimes(1);
    expect(mockDownloadForSyncClipboard).not.toHaveBeenCalled();
  });

  it('should use downloadForStorage when server is syncclipboard and history sync is disabled', async () => {
    mockConfigService.getConfig.mockResolvedValue({ enableHistorySync: false } as never);

    await new ClientService(new ClipboardSyncSession(server)).downloadData(remoteContent);

    expect(mockDownloadForStorage).toHaveBeenCalledTimes(1);
    expect(mockDownloadForStorage).toHaveBeenCalledWith(
      remoteContent,
      mockAPI,
      undefined,
      undefined
    );
    expect(mockDownloadForSyncClipboard).not.toHaveBeenCalled();
  });

  it('should use downloadForSyncClipboard when server is syncclipboard and history sync is enabled', async () => {
    mockConfigService.getConfig.mockResolvedValue({ enableHistorySync: true } as never);

    await new ClientService(new ClipboardSyncSession(server)).downloadData(remoteContent);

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
