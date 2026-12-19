/**
 * HistoryService
 * 作为 historyStore 与 HistoryStorage 之间的中间层，封装所有历史记录的 CRUD 操作。
 * 同时承担发布订阅职责：管理所有变更回调，HistoryStorage 不再直接维护订阅者列表。
 */

import type { HistoryItem, ClipboardContent } from '@/types/clipboard';
import type { HistoryFilter, HistorySort } from '@/types/storage';
import { recordedAttachmentUri } from '@/storage/historyAttachment';
import type { HistoryChangeCallback } from '@/storage/HistoryStorage';
import { HistorySyncStatus } from '@/types/clipboard';
import { clipboardContentToItem } from '@/utils/clipboard/convert';
import { File } from 'expo-file-system';
import { prepareHistoryFileUri } from '@/utils/fileStorage';
import { nativeCopyFile, type ProgressInfo } from 'native-util';
import { historyStorage } from '@/storage';
import { getProfileId } from '@/utils/clipboard/profileId';
import { getHistoryTransferQueue } from './HistoryTransferQueue';

/**
 * HistoryService - 历史记录业务服务
 * 作为 historyStore 和 HistoryStorage 之间的中间层，封装所有历史记录的 CRUD 操作，
 * 并统一管理变更通知的发布订阅。
 */
export class HistoryService {
  private changeCallbacks = new Set<HistoryChangeCallback>();

  constructor() {
    // 注册为 HistoryStorage 的唯一通知接收方，再由本服务向订阅者分发
    historyStorage.setOnChangeCallback((...args) => {
      for (const cb of this.changeCallbacks) {
        try {
          cb(...args);
        } catch (error) {
          console.error('[HistoryService] Error in change callback:', error);
        }
      }
    });
  }
  // ── CRUD ──────────────────────────────────────────────

  searchItems(
    filter?: HistoryFilter,
    sort?: HistorySort
  ): Promise<{ items: HistoryItem[]; total: number }> {
    return historyStorage.searchItems(filter, sort);
  }

  getItem(profileHash: string): Promise<HistoryItem | null> {
    return historyStorage.getItem(profileHash);
  }

  addItem(item: HistoryItem): Promise<HistoryItem> {
    return historyStorage.addItem(item);
  }

  withCachedAttachment<T>(item: HistoryItem, use: () => Promise<T>): Promise<T> {
    return historyStorage.withPendingAttachment(item, use, item.fileUri);
  }

  async addRemoteContent(content: ClipboardContent): Promise<HistoryItem> {
    const historyItem = clipboardContentToItem(content, {
      syncStatus: HistorySyncStatus.Synced,
    });

    const saved = await historyStorage.addItem(historyItem);
    // 远端卡片不能直接使用旧路径。保留库内登记，等新附件校验成功再替换。
    if (saved.fileUri && content.hasData) {
      return { ...saved, fileUri: recordedAttachmentUri(saved, content.type, content.fileSize) };
    }
    return saved;
  }

  async addLocalContent(
    content: ClipboardContent,
    signal?: AbortSignal,
    onProgress?: (info: ProgressInfo) => void
  ): Promise<HistoryItem> {
    const item = clipboardContentToItem(content, {
      fileUri: undefined,
      syncStatus: HistorySyncStatus.LocalOnly,
    });
    if (!content.hasData) {
      return historyStorage.addItem(item, signal);
    }
    const { fileName, profileHash } = content;
    if (!fileName || !profileHash) {
      throw new Error(
        '[HistoryService] addLocalContent: fileName and profileHash are required when hasData is true'
      );
    }
    return historyStorage.addItemWithAttachment(
      item,
      async () => {
        if (!content.fileUri) {
          throw new Error(
            '[HistoryService] addLocalContent: fileUri is required when hasData is true and file does not exist in history'
          );
        }
        const destUri = await prepareHistoryFileUri(content.type, profileHash, fileName);
        if (content.fileUri !== destUri) {
          const created = signal && !new File(destUri).exists;
          await nativeCopyFile(content.fileUri, destUri, signal, onProgress);
          if (created) {
            return { createdUri: destUri };
          }
        }
        return destUri;
      },
      signal
    );
  }

  addItems(items: HistoryItem[]): Promise<void> {
    return historyStorage.addItems(items);
  }

  updateItem(profileHash: string, updates: Partial<HistoryItem>): Promise<void> {
    return historyStorage.updateItem(profileHash, updates);
  }

  softDeleteItem(profileHash: string): Promise<void> {
    return historyStorage.softDeleteItem(profileHash);
  }

  /** 等该记录的附件传输退出后再写入删除标记。 */
  async deleteItemWithTransfers(item: HistoryItem): Promise<void> {
    const profileId = getProfileId(item.type, item.profileHash);
    await getHistoryTransferQueue().cancelProfileTransfers(profileId);
    await this.softDeleteItem(item.profileHash);
  }

  softDeleteItems(profileHashes: string[]): Promise<void> {
    return historyStorage.softDeleteItems(profileHashes);
  }

  /** 编辑历史标题和标签，自动更新版本并通知同步服务。 */
  updateMetadata(
    profileHash: string,
    changes: Pick<HistoryItem, 'title' | 'tags'>
  ): Promise<boolean> {
    return historyStorage.updateMetadata(profileHash, changes);
  }

  setStarred(profileHashes: readonly string[], starred: boolean): Promise<boolean> {
    return historyStorage.setStarred(profileHashes, starred);
  }

  editTags(profileHashes: readonly string[], add: readonly string[], remove: readonly string[]) {
    return historyStorage.editTags(profileHashes, add, remove);
  }

  toggleStar(profileHash: string): Promise<boolean> {
    return historyStorage.toggleStar(profileHash);
  }

  togglePin(profileHash: string): Promise<boolean> {
    return historyStorage.togglePin(profileHash);
  }

  incrementUseCount(profileHash: string): Promise<void> {
    return historyStorage.incrementUseCount(profileHash);
  }

  clear(): Promise<void> {
    return historyStorage.clear().then(() => {
      // 向订阅者发送 clear 事件
      for (const cb of this.changeCallbacks) {
        try {
          cb([], 'clear');
        } catch (error) {
          console.error('[HistoryService] Error in clear callback:', error);
        }
      }
    });
  }

  setSortConfig(sort: HistorySort): void {
    historyStorage.setSortConfig(sort);
  }

  // ── 发布订阅 ─────────────────────────────────────────

  addChangeCallback(callback: HistoryChangeCallback): void {
    this.changeCallbacks.add(callback);
  }

  removeChangeCallback(callback: HistoryChangeCallback): void {
    this.changeCallbacks.delete(callback);
  }
}

/** HistoryService 单例 */
export const historyService = new HistoryService();
