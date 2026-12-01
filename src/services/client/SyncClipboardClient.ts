import type { ClipboardContent } from '@/types/clipboard';
import { getHistoryTransferQueue, type ProgressCallback } from '../history/HistoryTransferQueue';
import { getReadyHistorySyncService } from '../history/historySyncReadiness';
import { historyService } from '../history/HistoryService';
import { clipboardContentToItem } from '@/utils/clipboard/convert';
import { HistorySyncStatus } from '@/types/clipboard';

export async function downloadForSyncClipboard(
  remoteContent: ClipboardContent,
  progress?: ProgressCallback,
  signal?: AbortSignal
): Promise<ClipboardContent> {
  if (!remoteContent.profileHash) {
    throw new Error('No profileHash in remoteContent');
  }

  const queue = getHistoryTransferQueue();

  try {
    const historyItem = clipboardContentToItem(remoteContent, {
      syncStatus: HistorySyncStatus.NeedSync,
    });
    await historyService.addItem(historyItem);
  } catch (e) {
    console.error('[ClientService] Failed to add history item before download:', e);
  }

  return await queue.executeImmediateDownload(remoteContent, progress, signal);
}

// 取消单次上传只结束其等待，共享历史服务继续启动。
async function waitForHistoryUpload(signal?: AbortSignal): Promise<void> {
  const aborted = () => new DOMException('Aborted', 'AbortError');
  if (signal?.aborted) throw aborted();
  let onAbort: (() => void) | undefined;
  const ready = getReadyHistorySyncService();
  try {
    const service = signal
      ? await Promise.race([
          ready,
          new Promise<never>((_, reject) => {
            onAbort = () => reject(aborted());
            signal.addEventListener('abort', onAbort);
          }),
        ])
      : await ready;
    if (!service || signal?.aborted) throw aborted();
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
}

export async function uploadForSyncClipboard(
  content: ClipboardContent,
  progress?: ProgressCallback,
  signal?: AbortSignal
): Promise<ClipboardContent> {
  if (!content.profileHash) {
    throw new Error('No profileHash in content');
  }

  if (content.type === 'Text' && content.hasData) {
    await waitForHistoryUpload(signal);
  }
  return await getHistoryTransferQueue().executeImmediateUpload(content, progress, signal);
}
