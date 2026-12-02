import { throwIfAborted } from '@/utils/abort';
import type { ClipboardContent } from '@/types/clipboard';
import type { ProgressCallback } from '../history/HistoryTransferQueue';
import { configService } from '../ConfigService';
import type { ClipboardSyncSession } from '../sync/ClipboardSyncSession';
import { contentToProfileDto } from '@/utils/clipboard/convert';
import { downloadForStorage, uploadForStorage } from './StorageClient';
import { downloadForSyncClipboard, uploadForSyncClipboard } from './SyncClipboardClient';

export class ClientService {
  constructor(private readonly session: ClipboardSyncSession) {}

  async downloadData(
    content: ClipboardContent,
    progress?: ProgressCallback,
    signal?: AbortSignal
  ): Promise<ClipboardContent> {
    const server = this.session.server;
    throwIfAborted(this.session.signal);

    if (server.type === 'syncclipboard') {
      const config = await configService.getConfig();
      throwIfAborted(this.session.signal);
      if (!config.enableHistorySync) {
        return downloadForStorage(content, this.session.api, progress, signal);
      }
      return downloadForSyncClipboard(content, server, progress, signal);
    }
    return downloadForStorage(content, this.session.api, progress, signal);
  }

  async uploadData(
    content: ClipboardContent,
    progress?: ProgressCallback,
    signal?: AbortSignal
  ): Promise<ClipboardContent | void> {
    const server = this.session.server;
    throwIfAborted(this.session.signal);

    if (server.type === 'syncclipboard') {
      const config = await configService.getConfig();
      throwIfAborted(this.session.signal);
      if (!config.enableHistorySync) {
        return uploadForStorage(content, this.session.api, progress, signal);
      }
      return uploadForSyncClipboard(content, server, progress, signal);
    }
    return uploadForStorage(content, this.session.api, progress, signal);
  }

  async setRemoteClipboard(
    content: ClipboardContent,
    progress?: ProgressCallback,
    signal?: AbortSignal
  ): Promise<void> {
    if (content.hasData) {
      await this.uploadData(content, progress, signal);
    }

    const apiClient = this.session.api;
    const profile = await contentToProfileDto(content, { signal });
    throwIfAborted(this.session.signal);
    throwIfAborted(signal);
    await apiClient.putClipboard(profile, signal);
  }
}
