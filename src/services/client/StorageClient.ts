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
  hasData: boolean,
  signal?: AbortSignal,
  onProgress?: DownloadProgressCallback
): Promise<ClipboardContent> {
  const needsDownload = hasData && content.fileName;

  if (!needsDownload) {
    return content;
  }

  // 仅在 profileHash 不为空时查询历史记录缓存
  if (content.profileHash) {
    const historyItem = await historyService.getItem(content.profileHash);
    if (historyItem?.type === content.type) {
      const cachedFile = getExistingFile(historyItem.fileUri);
      if (cachedFile) {
        return historyService.withCachedAttachment(historyItem, () =>
          addDownloadedFileToHistory(content, cachedFile.uri, hasData, signal)
        );
      }
    }
  }

  // 缓存未命中，流式下载到临时目录，避免加载进内存
  const fileName = content.fileName || 'data';
  const { transferDataHash } = content;
  // 待校验的副本独立暂存，失败时不能删除同名文件。
  const tempName = transferDataHash != null ? randomUUID() + getFileExtension(fileName) : fileName;
  const destUri = prepareTempFilePath(tempName);
  let result: ClipboardContent | undefined;
  try {
    const fileUri = await apiClient.downloadFile(fileName, destUri, signal, onProgress);
    result = await addDownloadedFileToHistory(content, fileUri, hasData, signal, transferDataHash);
    return result;
  } finally {
    if (transferDataHash != null && result?.fileUri !== destUri) {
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
  hasData: boolean,
  signal?: AbortSignal,
  transferDataHash?: string
): Promise<ClipboardContent> {
  let fileHash: string | undefined;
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
      hasData,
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
