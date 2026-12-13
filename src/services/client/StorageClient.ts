import type { ClipboardContent } from '@/types/clipboard';
import { getAPIClient } from '../ClientFactory';
import { WebDAVClient } from '@/api/clients/WebDAVClient';
import { randomUUID } from 'expo-crypto';
import { throwIfAborted } from '@/utils/async';
import type { ProgressInfo } from 'native-util';
import type { ProgressCallback } from '../history/HistoryTransferQueue';
import { clipboardContentToItem } from '@/utils/clipboard/convert';
import { historyService } from '../history/HistoryService';
import { prepareTempFilePath } from '@/utils/fileStorage';
import {
  calculateFileHash,
  calculateFileProfileHash,
  calculateFileHashes,
  compareHash,
} from '@/utils/hash';
import { ISyncClipboardAPI, type DownloadProgressCallback } from '@/api/clients/APIClient';
import { HistorySyncStatus } from '@/types/clipboard';
import { getExistingFile } from '@/utils/fileActions';

async function downloadAndAddToHistory(
  content: ClipboardContent,
  apiClient: ISyncClipboardAPI,
  signal?: AbortSignal,
  onProgress?: DownloadProgressCallback
): Promise<ClipboardContent> {
  const fileName = content.fileName;
  if (!content.hasData || !fileName) {
    return content;
  }

  // 仅在 profileHash 不为空时查询历史记录缓存
  if (content.profileHash) {
    const historyItem = await historyService.getItem(content.profileHash);
    if (historyItem?.type === content.type) {
      const cachedFile = getExistingFile(historyItem.fileUri);
      if (cachedFile) {
        return historyService.withCachedAttachment(historyItem, () =>
          addDownloadedFileToHistory(content, cachedFile.uri, signal)
        );
      }
    }
  }

  // 缓存未命中，流式下载到临时目录，避免加载进内存
  if (!(apiClient instanceof WebDAVClient)) {
    const destUri = prepareTempFilePath(fileName);
    const fileUri = await apiClient.downloadFile(fileName, destUri, signal, onProgress);
    return addDownloadedFileToHistory(content, fileUri, signal);
  }

  // 独立暂存，校验失败或历史复用已有附件时只清理本次副本。
  const fileUri = prepareTempFilePath(randomUUID());
  let keepTemporaryFile = false;
  try {
    await apiClient.downloadFile(fileName, fileUri, signal, onProgress);
    const expected = content.transferDataHash;
    let profileHash = content.profileHash;
    let fileHash: string | undefined;
    // 历史标识与传输校验独立。旧记录缺少标识时，长文本用全文，其他类型沿用原有文件键。
    if (!profileHash && content.type !== 'Text') {
      ({ fileHash, profileHash } = await calculateFileHashes(fileUri, fileName, signal));
    } else if (expected != null || content.type === 'Image' || !profileHash) {
      fileHash = await calculateFileHash(fileUri, signal);
      profileHash ||= fileHash;
    }
    throwIfAborted(signal);
    if (expected != null && !compareHash(expected, fileHash ?? '')) {
      throw new Error('WebDAV attachment hash mismatch');
    }
    const stored = await saveDownloadedContent({
      ...content,
      fileUri,
      profileHash,
      downloadedFileHash: content.profileHash ? undefined : fileHash,
      localClipboardHash: content.type === 'Image' ? fileHash : content.localClipboardHash,
    });
    keepTemporaryFile = stored.fileUri === fileUri;
    return stored;
  } finally {
    if (!keepTemporaryFile) {
      try {
        getExistingFile(fileUri)?.delete();
      } catch (error) {
        console.warn('[StorageClient] Failed to remove unused WebDAV download:', error);
      }
    }
  }
}

async function addDownloadedFileToHistory(
  content: ClipboardContent,
  fileUri: string,
  signal?: AbortSignal
): Promise<ClipboardContent> {
  // 如果 profileHash 为空，下载完成后重新计算
  let profileHash = content.profileHash;
  if (!profileHash) {
    profileHash = await calculateFileProfileHash(fileUri, content.fileName || 'data');
  }

  const updatedContent: ClipboardContent = {
    ...content,
    fileUri,
    profileHash,
    localClipboardHash:
      content.type === 'Image'
        ? await calculateFileHash(fileUri, signal)
        : content.localClipboardHash,
  };

  return saveDownloadedContent(updatedContent);
}

async function saveDownloadedContent(updatedContent: ClipboardContent): Promise<ClipboardContent> {
  try {
    const item = clipboardContentToItem(updatedContent, {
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
