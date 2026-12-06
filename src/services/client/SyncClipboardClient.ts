import type { SyncClipboardClient } from '@/api/clients/SyncClipboardClient';
import type { ServerConfig } from '@/types/api';
import type { ClipboardContent } from '@/types/clipboard';
import type { ProgressCallback } from '../history/HistoryTransferQueue';
import { getHistorySyncService } from '../history/HistorySyncService';

export function downloadForSyncClipboard(
  remoteContent: ClipboardContent,
  _server: ServerConfig,
  progress?: ProgressCallback,
  signal?: AbortSignal
): Promise<ClipboardContent> {
  return getHistorySyncService().executeImmediateTransfer(
    'download',
    remoteContent,
    progress,
    signal
  );
}

export function uploadForSyncClipboard(
  content: ClipboardContent,
  client: SyncClipboardClient,
  progress?: ProgressCallback,
  signal?: AbortSignal
): Promise<ClipboardContent> {
  return getHistorySyncService().executeImmediateTransfer(
    'upload',
    content,
    progress,
    signal,
    client
  );
}
