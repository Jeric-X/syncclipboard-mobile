import type { ClipboardContent } from '@/types/clipboard';
import type { ProgressCallback } from '../history/HistoryTransferQueue';
import { configService } from '../ConfigService';
import type { ServerConfig } from '@/types/api';
import { abortError } from '@/utils/async';
import { createClientFromConfig } from '../ClientFactory';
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

  async setRemoteClipboard(
    content: ClipboardContent,
    progress: ProgressCallback | undefined,
    signal: AbortSignal,
    server: ServerConfig
  ): Promise<void> {
    const api = createClientFromConfig(server);
    if (content.hasData) {
      const useHistory =
        server.type === 'syncclipboard' && (await configService.getConfig()).enableHistorySync;
      if (signal.aborted) {
        throw abortError();
      }
      if (useHistory) {
        await uploadForSyncClipboard(content, server, progress, signal);
      } else {
        await uploadForStorage(content, api, progress, signal);
      }
    }
    const profile = await contentToProfileDto(content, { signal });
    if (signal.aborted) {
      throw abortError();
    }
    await api.putClipboard(profile, signal);
  }
}

export function getClientService(): ClientService {
  return ClientService.getInstance();
}
