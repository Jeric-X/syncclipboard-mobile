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
  return getHistorySyncService().enqueueAttachmentAndWait(
    'download',
    remoteContent,
    progress,
    signal
  );
}

export function uploadForSyncClipboard(
  content: ClipboardContent,
  _server: ServerConfig,
  progress?: ProgressCallback,
  signal?: AbortSignal
): Promise<ClipboardContent> {
  return getHistorySyncService().enqueueAttachmentAndWait('upload', content, progress, signal);
}
