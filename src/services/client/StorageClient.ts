import { attachmentByteSize, recordedAttachmentUri } from '@/storage/historyAttachment';
import { randomUUID } from 'expo-crypto';
import type { ClipboardContent } from '@/types/clipboard';
import { getAPIClient } from '../ClientFactory';
import type { ProgressInfo } from 'native-util';
import type { ProgressCallback } from '../history/HistoryTransferQueue';
import { clipboardContentToItem } from '@/utils/clipboard/convert';
import { historyService } from '../history/HistoryService';
import { getFileExtension, prepareTempFilePath } from '@/utils/fileStorage';
import { calculateFileHash, calculateFileHashes, compareHash } from '@/utils/hash';
import { throwIfAborted } from '@/utils/async';
import { ISyncClipboardAPI, type DownloadProgressCallback } from '@/api/clients/APIClient';
import { HistorySyncStatus } from '@/types/clipboard';
import { getExistingFile } from '@/utils/fileActions';

async function downloadAndAddToHistory(
  content: ClipboardContent,
  apiClient: ISyncClipboardAPI,
  signal?: AbortSignal,
  onProgress?: DownloadProgressCallback
): Promise<ClipboardContent> {
  const needsDownload = content.hasData && content.fileName;

  if (!needsDownload) {
    return content;
  }

  const historyItem = content.profileHash
    ? await historyService.getItem(content.profileHash)
    : null;
  const expectedSize = attachmentByteSize(content.type, content.fileSize, historyItem);
  const cachedUri = recordedAttachmentUri(historyItem, content.type, expectedSize);
  if (historyItem && cachedUri) {
    return historyService.withCachedAttachment(historyItem, () =>
      addDownloadedFileToHistory(content, cachedUri, signal, {
        cachedHash: historyItem.localClipboardHash,
      })
    );
  }

  // 缓存未命中，流式下载到临时目录，避免加载进内存
  const fileName = content.fileName || 'data';
  const { transferDataHash } = content;
  // 待校验的副本独立暂存，失败时不能删除同名文件。
  const needsValidation = transferDataHash != null || expectedSize !== undefined;
  const tempName = needsValidation ? randomUUID() + getFileExtension(fileName) : fileName;
  const destUri = prepareTempFilePath(tempName);
  let result: ClipboardContent | undefined;
  try {
    const fileUri = await apiClient.downloadFile(fileName, destUri, signal, onProgress);
    if (expectedSize !== undefined && getExistingFile(fileUri)?.size !== expectedSize) {
      throw new Error('Attachment size mismatch');
    }
    result = await addDownloadedFileToHistory(content, fileUri, signal, { transferDataHash });
    return result;
  } finally {
    if (needsValidation && result?.fileUri !== destUri) {
      try {
        getExistingFile(destUri)?.delete();
      } catch (error) {
        console.warn('[StorageClient] Failed to remove temporary download:', error);
      }
    }
  }
}

async function addDownloadedFileToHistory(
  content: ClipboardContent,
  fileUri: string,
  signal: AbortSignal | undefined,
  { cachedHash, transferDataHash }: { cachedHash?: string; transferDataHash?: string }
): Promise<ClipboardContent> {
  let fileHash = cachedHash;
  let profileHash = content.profileHash;
  if (!profileHash) {
    ({ profileHash, fileHash } = await calculateFileHashes(
      fileUri,
      content.fileName || 'data',
      signal
    ));
  }

  if (transferDataHash != null) {
    fileHash ??= await calculateFileHash(fileUri, signal);
    throwIfAborted(signal);
    if (!compareHash(fileHash, transferDataHash)) {
      throw new Error('Attachment hash mismatch');
    }
  }

  const updatedContent: ClipboardContent = {
    ...content,
    fileUri,
    profileHash,
    localClipboardHash:
      content.type === 'Image'
        ? (fileHash ?? (await calculateFileHash(fileUri, signal)))
        : content.localClipboardHash,
  };

  // 写入历史记录
  try {
    const item = clipboardContentToItem(updatedContent, {
      profileHash: profileHash || '',
      syncStatus: HistorySyncStatus.Synced,
    });
    const storedItem = await historyService.addItem(item);
    if (storedItem?.fileUri) {
      return { ...updatedContent, fileUri: storedItem.fileUri };
    }
  } catch (error) {
    console.error('[StorageClient] Failed to add to history:', error);
  }

  return updatedContent;
}

export async function downloadForStorage(
  remoteContent: ClipboardContent,
  progress?: ProgressCallback,
  signal?: AbortSignal
): Promise<ClipboardContent> {
  try {
    const apiClient = await getAPIClient();
    const updatedContent = await downloadAndAddToHistory(
      remoteContent,
      apiClient,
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
    const err = error as Error;
    const msg = err?.message?.toLowerCase() ?? '';
    if (err?.name === 'AbortError' || msg.includes('abort') || msg.includes('cancel')) {
      return remoteContent;
    }
    throw error;
  }
}

export async function uploadForStorage(
  apiClient: ISyncClipboardAPI,
  content: ClipboardContent,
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
