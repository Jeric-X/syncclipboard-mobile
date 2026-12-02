import type { ServerConfig } from '@/types/api';
import { waitAsync, throwIfAborted } from '@/utils/async';
import { getHistoryDownloadSignals } from '../sync/RemoteClipboardDownload';
import { waitForHistoryTransfer } from '../history/historySyncReadiness';
import type { ClipboardContent } from '@/types/clipboard';
import { getHistoryTransferQueue, type ProgressCallback } from '../history/HistoryTransferQueue';
import { historyService } from '../history/HistoryService';
import { clipboardContentToItem } from '@/utils/clipboard/convert';
import { HistorySyncStatus } from '@/types/clipboard';

export async function downloadForSyncClipboard(
  remoteContent: ClipboardContent,
  server: ServerConfig,
  progress?: ProgressCallback,
  signal?: AbortSignal
): Promise<ClipboardContent> {
  if (!remoteContent.profileHash) {
    throw new Error('No profileHash in remoteContent');
  }

  try {
    const historyItem = clipboardContentToItem(remoteContent, {
      syncStatus: HistorySyncStatus.NeedSync,
    });
    await historyService.addItem(historyItem);
  } catch (e) {
    console.error('[ClientService] Failed to add history item before download:', e);
  }

  await waitForHistoryTransfer(server, signal);
  if (signal) throwIfAborted(signal);
  const { transfer, superseded } = getHistoryDownloadSignals(signal);
  const download = getHistoryTransferQueue().executeImmediateDownload(
    remoteContent,
    progress,
    transfer
  );
  return waitAsync(download, superseded);
}

export async function uploadForSyncClipboard(
  content: ClipboardContent,
  server: ServerConfig,
  progress?: ProgressCallback,
  signal?: AbortSignal
): Promise<ClipboardContent> {
  if (!content.profileHash) {
    throw new Error('No profileHash in content');
  }

  await waitForHistoryTransfer(server, signal);
  return await getHistoryTransferQueue().executeImmediateUpload(content, progress, signal);
}
