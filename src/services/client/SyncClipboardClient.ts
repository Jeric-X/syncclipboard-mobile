import { throwIfAborted } from '@/utils/abort';
import type { ServerConfig } from '@/types/api';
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

  const binding = await waitForHistoryTransfer(server, signal);
  throwIfAborted(signal);
  throwIfAborted(binding.signal);
  try {
    const historyItem = clipboardContentToItem(remoteContent, {
      syncStatus: HistorySyncStatus.NeedSync,
    });
    await historyService.addItem(historyItem);
  } catch (e) {
    console.error('[ClientService] Failed to add history item before download:', e);
  }

  return await getHistoryTransferQueue().executeImmediateDownload(
    remoteContent,
    progress,
    signal,
    binding.api
  );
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

  const { api } = await waitForHistoryTransfer(server, signal);
  return await getHistoryTransferQueue().executeImmediateUpload(content, progress, signal, api);
}
