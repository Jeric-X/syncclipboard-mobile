import axios from 'axios';
import { S3Client } from '@/api/clients/S3Client';
import { WebDAVClient } from '@/api/clients/WebDAVClient';
import { DEFAULT_APP_CONFIG } from '@/types/storage';
import { SyncClipboardClient } from '@/api/clients/SyncClipboardClient';
import { getAPIClient } from '@/services/ClientFactory';
import type { ClipboardContent } from '@/types/clipboard';

jest.mock('@/services/ConfigService', () => ({
  configService: {
    getActiveServer: jest.fn(),
    getConfig: jest.fn(),
    getModule: jest.fn(),
  },
}));

jest.mock('@/services/ClientFactory', () => ({
  getAPIClient: jest.fn(),
}));

jest.mock('@/services/client/SyncClipboardClient', () => ({
  downloadForSyncClipboard: jest.fn(),
  uploadForSyncClipboard: jest.fn(),
}));

import { getClientService } from '@/services/client/ClientService';
import { configService } from '@/services/ConfigService';
import { HistoryAPINotInitializedError, RecordNotFoundError } from '@/errors';
import * as storage from '@/services/client/StorageClient';
import { downloadForSyncClipboard } from '@/services/client/SyncClipboardClient';
import { uploadForSyncClipboard } from '@/services/client/SyncClipboardClient';

describe('ClientService.setRemoteClipboard', () => {
  const mockConfigService = configService as jest.Mocked<typeof configService>;
  const mockUploadForSyncClipboard = jest.mocked(uploadForSyncClipboard);
  const client = new SyncClipboardClient({ baseURL: 'https://sync.example.com' });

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
    jest.mocked(getAPIClient).mockResolvedValue(client);
    jest.spyOn(client, 'putContent');
    jest.spyOn(client, 'putClipboard').mockResolvedValue(undefined);
  });

  it('uploads via storage when the SyncClipboard history queue is disabled', async () => {
    mockConfigService.getModule.mockResolvedValue({
      ...DEFAULT_APP_CONFIG,
      enableHistorySync: false,
    });
    jest.spyOn(client, 'getRecord').mockRejectedValue(new RecordNotFoundError('Image-abc123'));
    const upload = jest.spyOn(client, 'uploadRecord').mockImplementation(async (record) => record);
    await getClientService().setRemoteClipboard(content);
    expect(client.putContent).toHaveBeenCalledWith(content, {
      signal: undefined,
      onProgress: undefined,
    });
    expect(mockUploadForSyncClipboard).not.toHaveBeenCalled();
    expect(upload).toHaveBeenCalledTimes(1);
    expect(client.putClipboard).toHaveBeenCalledTimes(1);
  });

  it.each(['WebDAV', 'S3'])('publishes once after uploading the file on %s', async (backend) => {
    const transport = axios.create();
    jest.spyOn(transport, 'head').mockResolvedValue({});
    const create = jest.spyOn(axios, 'create').mockReturnValueOnce(transport);
    const storageClient =
      backend === 'WebDAV'
        ? new WebDAVClient({ baseURL: 'https://dav.example.com' })
        : new S3Client({ bucketName: 'test-bucket', accessKeyId: 'test', secretAccessKey: 'test' });
    create.mockRestore();
    jest.mocked(getAPIClient).mockResolvedValue(storageClient);
    const upload = jest.spyOn(storageClient, 'putFile').mockResolvedValue(undefined);
    const publish = jest.spyOn(storageClient, 'putClipboard').mockResolvedValue(undefined);

    await getClientService().setRemoteClipboard(content);

    expect(upload).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(upload.mock.invocationCallOrder[0]).toBeLessThan(publish.mock.invocationCallOrder[0]);
  });

  it('does not bypass WebDAV attachment checks when hasData is false on an image', async () => {
    const storageClient = new WebDAVClient({ baseURL: 'https://dav.example.com' });
    jest.mocked(getAPIClient).mockResolvedValue(storageClient);
    const publish = jest.spyOn(storageClient, 'putClipboard').mockResolvedValue(undefined);
    const missing = { ...content, hasData: false, fileUri: undefined };

    await expect(getClientService().setRemoteClipboard(missing)).rejects.toThrow();
    expect(publish).not.toHaveBeenCalled();
  });

  it('does not publish a clipboard record when the attachment upload fails', async () => {
    const storageClient = new WebDAVClient({ baseURL: 'https://dav.example.com' });
    jest.mocked(getAPIClient).mockResolvedValue(storageClient);
    jest.spyOn(storageClient, 'putFile').mockRejectedValue(new Error('upload failed'));
    const publish = jest.spyOn(storageClient, 'putClipboard').mockResolvedValue(undefined);

    await expect(getClientService().setRemoteClipboard(content)).rejects.toThrow('upload failed');
    expect(publish).not.toHaveBeenCalled();
  });

  it('uploads via the history queue when enabled and publishes to the original client', async () => {
    mockConfigService.getModule.mockResolvedValue({
      ...DEFAULT_APP_CONFIG,
      enableHistorySync: true,
    });
    await getClientService().setRemoteClipboard(content);
    expect(mockUploadForSyncClipboard).toHaveBeenCalledWith(content, client, undefined, undefined);
    expect(client.putContent).not.toHaveBeenCalled();
    expect(client.putClipboard).toHaveBeenCalledTimes(1);
    expect(getAPIClient).toHaveBeenCalledTimes(1);
  });

  it('publishes inline text without queuing an attachment', async () => {
    const text: ClipboardContent = {
      type: 'Text',
      text: 'hello',
      profileHash: 'abc',
      hasData: false,
    };
    await getClientService().setRemoteClipboard(text);
    expect(client.putClipboard).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'hello' }),
      undefined
    );
    expect(client.putContent).not.toHaveBeenCalled();
    expect(mockUploadForSyncClipboard).not.toHaveBeenCalled();
  });

  it('rejects a late upload from A after cancellation and publishes the retry on B', async () => {
    const oldClient = new WebDAVClient({ baseURL: 'https://a.example.com' });
    const nextClient = new WebDAVClient({ baseURL: 'https://b.example.com' });
    jest.spyOn(oldClient, 'putClipboard').mockResolvedValue(undefined);
    jest.spyOn(nextClient, 'putClipboard').mockResolvedValue(undefined);
    jest.spyOn(nextClient, 'putContent');
    jest.spyOn(nextClient, 'putFile').mockResolvedValue(undefined);
    const controller = new AbortController();
    const getClient = jest.mocked(getAPIClient);
    getClient.mockResolvedValue(oldClient);
    jest.spyOn(oldClient, 'putContent').mockImplementationOnce(async () => {
      getClient.mockResolvedValue(nextClient);
      controller.abort();
    });

    await expect(
      getClientService().setRemoteClipboard(content, undefined, controller.signal)
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(nextClient.putClipboard).not.toHaveBeenCalled();
    expect(oldClient.putClipboard).not.toHaveBeenCalled();

    await getClientService().setRemoteClipboard(content);
    expect(oldClient.putContent).toHaveBeenCalledTimes(1);
    expect(nextClient.putContent).toHaveBeenCalledTimes(1);
    expect(nextClient.putClipboard).toHaveBeenCalledTimes(1);
    expect(getClient).toHaveBeenCalledTimes(2);
  });
});

describe('ClientService.downloadData', () => {
  const mockConfigService = configService as jest.Mocked<typeof configService>;
  const mockDownloadForStorage = jest.spyOn(storage, 'downloadForStorage');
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
