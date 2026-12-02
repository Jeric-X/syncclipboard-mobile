import { publishDownloadedAttachment, withDownloadedAttachment } from '../sync/attachmentDownload';
import { throwIfAborted } from '@/utils/abort';
import type { ClipboardContent } from '@/types/clipboard';
import type { ProgressInfo } from 'native-util';
import type { ProgressCallback } from '../history/HistoryTransferQueue';
import { clipboardContentToItem } from '@/utils/clipboard/convert';
import { historyService } from '../history/HistoryService';
import { prepareHistoryFileUri } from '@/utils/fileStorage';
import { calculateFileHash, calculateFileProfileHash } from '@/utils/hash';
import { ISyncClipboardAPI, type DownloadProgressCallback } from '@/api/clients/APIClient';
import { HistorySyncStatus } from '@/types/clipboard';
import { File } from 'expo-file-system';

async function downloadAndAddToHistory(
  content: ClipboardContent,
  apiClient: ISyncClipboardAPI,
  hasData: boolean,
  signal?: AbortSignal,
  onProgress?: DownloadProgressCallback
): Promise<ClipboardContent> {
  const needsDownload = hasData && content.fileName;

  if (!needsDownload) {
    return content;
  }

  let fileUri: string | undefined;

  // 仅在 profileHash 不为空时查询历史记录缓存
  if (content.profileHash) {
    const historyItem = await historyService.getItem(content.profileHash);
    if (historyItem?.fileUri) {
      const cachedFile = new File(historyItem.fileUri);
      if (cachedFile.exists) {
        fileUri = historyItem.fileUri;
      }
    }
  }

  if (fileUri) return recordDownloadedContent(content, fileUri, signal);
  const fileName = content.fileName!;
  return withDownloadedAttachment(
    signal,
    (uri) => apiClient.downloadFile(fileName, uri, signal, onProgress),
    async (file) => {
      const hash =
        content.profileHash || (await calculateFileProfileHash(file.uri, fileName, signal));
      const destination = new File(await prepareHistoryFileUri(content.type, hash, fileName));
      throwIfAborted(signal);
      await publishDownloadedAttachment(file, destination, signal);
      return recordDownloadedContent({ ...content, profileHash: hash }, destination.uri, signal);
    }
  );
}

async function recordDownloadedContent(
  content: ClipboardContent,
  fileUri: string,
  signal?: AbortSignal
) {
  const result = {
    ...content,
    fileUri,
    localClipboardHash:
      content.type === 'Image'
        ? await calculateFileHash(fileUri, signal)
        : content.localClipboardHash,
  };
  throwIfAborted(signal);
  try {
    await historyService.addItem(
      clipboardContentToItem(result, { syncStatus: HistorySyncStatus.Synced }),
      signal
    );
  } catch (error) {
    throwIfAborted(signal);
    console.error('[StorageClient] Failed to add to history:', error);
  }
  return result;
}

export async function downloadForStorage(
  remoteContent: ClipboardContent,
  apiClient: ISyncClipboardAPI,
  progress?: ProgressCallback,
  signal?: AbortSignal
): Promise<ClipboardContent> {
  try {
    const updatedContent = await downloadAndAddToHistory(
      remoteContent,
      apiClient,
      remoteContent.hasData,
      signal,
      (info: ProgressInfo) => {
        if (progress) {
          progress({
            progress: info.progress,
            bytesTransferred: info.bytesTransferred,
            totalBytes: info.totalBytes,
          });
        }
      }
    );
    return updatedContent;
  } catch (error) {
    throwIfAborted(signal);
    const err = error as Error;
    const msg = err?.message?.toLowerCase() ?? '';
    if (err?.name === 'AbortError' || msg.includes('abort') || msg.includes('cancel')) {
      return remoteContent;
    }
    throw error;
  }
}

export async function uploadForStorage(
  content: ClipboardContent,
  apiClient: ISyncClipboardAPI,
  progress?: ProgressCallback,
  signal?: AbortSignal
): Promise<void> {
  await apiClient.putContent(content, {
    signal,
    onProgress: progress
      ? (info: ProgressInfo) => {
          progress({
            progress: info.progress,
            bytesTransferred: info.bytesTransferred,
            totalBytes: info.totalBytes,
          });
        }
      : undefined,
  });
}
