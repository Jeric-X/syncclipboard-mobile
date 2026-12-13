import type { ClipboardContent } from '@/types/clipboard';
import { getAPIClient } from '../ClientFactory';
import { WebDAVClient } from '@/api/clients/WebDAVClient';
import { downloadVerifiedWebDAV } from './webDAVDownload';
import type { ProgressInfo } from 'native-util';
import type { ProgressCallback } from '../history/HistoryTransferQueue';
import { clipboardContentToItem } from '@/utils/clipboard/convert';
import { historyService } from '../history/HistoryService';
import { prepareTempFilePath } from '@/utils/fileStorage';
import { calculateFileHash, calculateFileProfileHash } from '@/utils/hash';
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
  if (apiClient instanceof WebDAVClient) {
    const verified = await downloadVerifiedWebDAV(apiClient, content, fileName, signal, onProgress);
    const stored = await saveDownloadedContent(verified);
    // 补算哈希后可能复用已有历史附件，只清理本次未被移动的独立副本。
    if (stored.fileUri !== verified.fileUri) {
      try {
        getExistingFile(verified.fileUri)?.delete();
      } catch (error) {
        console.warn('[StorageClient] Failed to remove unused WebDAV download:', error);
      }
    }
    return stored;
  }
  const destUri = prepareTempFilePath(fileName);
  const fileUri = await apiClient.downloadFile(fileName, destUri, signal, onProgress);
  return addDownloadedFileToHistory(content, fileUri, signal);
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
