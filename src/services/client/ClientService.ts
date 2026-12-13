import { SyncClipboardClient } from '@/api/clients/SyncClipboardClient';
import { WebDAVClient } from '@/api/clients/WebDAVClient';
import type { ISyncClipboardAPI } from '@/api/clients/APIClient';
import { abortError } from '@/utils/async';
import type { ClipboardContent } from '@/types/clipboard';
import type { ProgressCallback } from '../history/HistoryTransferQueue';
import { configService } from '../ConfigService';
import { getAPIClient } from '../ClientFactory';
import { contentToProfileDto } from '@/utils/clipboard/convert';
import { downloadForStorage, uploadForStorage } from './StorageClient';
import { downloadForSyncClipboard, uploadForSyncClipboard } from './SyncClipboardClient';

export class ClientService {
  private static instance: ClientService;

  private constructor() {}

  static getInstance(): ClientService {
    if (!ClientService.instance) {
      ClientService.instance = new ClientService();
    }
    return ClientService.instance;
  }

  async downloadData(
    content: ClipboardContent,
    progress?: ProgressCallback,
    signal?: AbortSignal
  ): Promise<ClipboardContent> {
    const server = await configService.getActiveServer();
    if (!server) {
      throw new Error('No active server configured');
    }

    if (server.type === 'syncclipboard') {
      const config = await configService.getConfig();
      if (!config.enableHistorySync) {
        return downloadForStorage(content, progress, signal);
      }
      return downloadForSyncClipboard(content, server, progress, signal);
    }
    return downloadForStorage(content, progress, signal);
  }

  private async publishProfile(
    apiClient: ISyncClipboardAPI,
    content: ClipboardContent,
    signal?: AbortSignal
  ): Promise<void> {
    const profile = await contentToProfileDto(content, { signal });
    if (signal?.aborted) {
      throw abortError();
    }
    await apiClient.putClipboard(profile, signal);
  }

  async setRemoteClipboard(
    content: ClipboardContent,
    progress?: ProgressCallback,
    signal?: AbortSignal
  ): Promise<void> {
    const apiClient = await getAPIClient();
    if (signal?.aborted) {
      throw abortError();
    }
    // WebDAV 还需根据转换后的 profile 判断附件是否必需。
    if (!content.hasData && !(apiClient instanceof WebDAVClient)) {
      return this.publishProfile(apiClient, content, signal);
    }

    if (apiClient instanceof SyncClipboardClient) {
      const { enableHistorySync } = await configService.getModule('history');
      if (enableHistorySync) {
        const uploaded = await uploadForSyncClipboard(content, apiClient, progress, signal);
        // 队列可能复用已有附件（例如同一文件组之前的 ZIP），摘要应来自该副本。
        const source = uploaded?.fileUri ? uploaded : content;
        return this.publishProfile(
          apiClient,
          {
            ...content,
            fileUri: source.fileUri,
            transferDataHash: source.transferDataHash,
            localClipboardHash: source.localClipboardHash,
          },
          signal
        );
      }
    }

    // 存储客户端在附件就绪后已发布剪贴板记录。
    await uploadForStorage(apiClient, content, progress, signal);
    if (signal?.aborted) {
      throw abortError();
    }
  }
}

export function getClientService(): ClientService {
  return ClientService.getInstance();
}
