/**
 * History Storage Service
 * 历史记录存储服务 - 管理剪贴板历史记录
 */

import {
  type HistoryCapabilities,
  editTags,
  needsMetadataBackfill,
  normalizeHistoryMetadata,
  normalizeTitleEdit,
  sameTags,
} from '../services/history/historyMetadata';
import { nativeSleep } from 'native-timer';
import { getExistingFile } from '@/utils/fileActions';
import { attachmentByteSize, recordedAttachmentUri } from './historyAttachment';
import { withAttachmentWrite } from './historyAttachmentWrite';
import { abortError, AsyncSemaphore, throwIfAborted } from '../utils/async';
import { HistoryItem, HistorySyncStatus, isLocalFileReady } from '../types/clipboard';
import { HistoryFilter, HistorySort } from '../types/storage';
import {
  getHistoryFileDir,
  deleteHistoryFileDir,
  initFileStorage,
  HISTORY_BASE_DIR,
} from '../utils/fileStorage';
import { compareHash, getProfileId, hashKey } from '../utils/clipboard/profileId';
import {
  canonicalAttachmentPath,
  historyCleanupRoot,
  referencedAttachmentDirectory,
} from './historyAttachmentPath';
import { configService } from '../services/ConfigService';
import { HistoryDatabase } from './HistoryDatabase';
import { File, Directory } from 'expo-file-system';

export { recordedAttachmentUri };

/**
 * 历史记录变更事件类型
 */
export type HistoryChangeAction = 'add' | 'update' | 'delete' | 'clear';

/**
 * 历史记录存储服务
 */
export type HistoryChangeCallback = (
  items: HistoryItem[],
  action: HistoryChangeAction,
  source?: 'pull'
) => void;

type RemoteFlags = 'starred' | 'pinned' | 'isDeleted';
type RemoteHistoryItem = Omit<HistoryItem, RemoteFlags> & Partial<Pick<HistoryItem, RemoteFlags>>;

const HISTORY_BATCH_SIZE = 128;
const DIRECTORY_DELETE_BATCH_SIZE = 16;

function matchesSyncSnapshot(current: HistoryItem, sent: HistoryItem): boolean {
  return (
    current.type === sent.type &&
    Object.is(current.timestamp, sent.timestamp) &&
    Object.is(current.version, sent.version) &&
    Object.is(current.lastModified, sent.lastModified) &&
    current.title === sent.title &&
    sameTags(current.tags, sent.tags) &&
    current.syncStatus === sent.syncStatus
  );
}

/** 修改时间相差超过五分钟时按时间比较，否则按版本比较。正数表示本地较新。 */
function compareHistoryVersions(
  local: HistoryItem,
  remoteVersion: number,
  remoteModified: number
): number {
  const timeDifference = (local.lastModified || 0) - remoteModified;
  const haveTimestamps = local.lastModified > 0 && remoteModified > 0;
  if (haveTimestamps && Math.abs(timeDifference) > 5 * 60 * 1000) {
    return timeDifference;
  }
  return (local.version || 0) - remoteVersion;
}

/** 带取消信号的大批操作定期让出 JS 线程，让前台和后台的取消事件都有机会运行。 */
async function forEachInBatches<T>(
  items: readonly T[],
  signal: AbortSignal | undefined,
  visit: (item: T, index: number) => void,
  batchSize = HISTORY_BATCH_SIZE
): Promise<void> {
  for (const [index, item] of items.entries()) {
    if (signal && index > 0 && index % batchSize === 0) {
      await nativeSleep(1, signal);
    }
    throwIfAborted(signal);
    visit(item, index);
  }
  throwIfAborted(signal);
}

export class HistoryStorage {
  private static instance: HistoryStorage | null = null;
  private history: HistoryItem[] = [];
  private initialized = false;
  private readonly pendingAttachments = new Set<{ directory: string; cachedDirectory?: string }>();
  // 可取消的准备阶段改过内存，提交前退出时需重新加载。
  private hasPendingEdits = false;
  private readonly access = new AsyncSemaphore(1);
  private maxHistorySize = 1000;
  private onChangeCallback: HistoryChangeCallback | null = null;
  private pendingChanges: { items: HistoryItem[]; action: HistoryChangeAction }[] = [];
  private notifyTimer: NodeJS.Timeout | null = null;
  private static readonly NOTIFY_BATCH_SIZE = 50;
  private static readonly NOTIFY_DELAY_MS = 100;
  private sortConfig: HistorySort = { field: 'timestamp', order: 'desc' };

  private requestedSort = this.sortConfig;

  constructor(private database = new HistoryDatabase()) {}

  /**
   * 获取单例实例
   */
  public static getInstance(): HistoryStorage {
    if (!HistoryStorage.instance) {
      HistoryStorage.instance = new HistoryStorage();
    }
    return HistoryStorage.instance;
  }

  /**
   * 设置排序配置，下一次访问历史记录时在锁内重排
   */
  public setSortConfig(sort: HistorySort): void {
    this.requestedSort = { ...sort };
  }

  /**
   * 获取当前排序配置
   */
  public getSortConfig(): HistorySort {
    return { ...this.requestedSort };
  }

  /**
   * 获取排序字段的值
   */
  private getSortValue(item: HistoryItem): number {
    switch (this.sortConfig.field) {
      case 'timestamp':
        return item.timestamp;
      case 'lastAccessed':
        return item.lastAccessed || item.timestamp;
      case 'useCount':
        return item.useCount || 0;
      case 'size':
        return item.size || 0;
      default:
        return item.timestamp;
    }
  }

  private findHistoryIndex(profileHash: string, signal?: AbortSignal): number {
    return this.history.findIndex((item) => {
      throwIfAborted(signal);
      return compareHash(item.profileHash, profileHash);
    });
  }

  /**
   * 二分查找插入位置（参照桌面端 InsertHistoryInOrder 实现）
   * pinned 项始终排在非 pinned 项之前
   */
  private findInsertIndex(item: HistoryItem, signal?: AbortSignal): number {
    const isDesc = this.sortConfig.order === 'desc';
    const isPinned = item.pinned;
    let searchStart = 0;
    let searchEnd = this.history.length;

    if (isPinned) {
      // pinned 只在 pinned 区域内查找
      searchEnd = this.history.findIndex((i) => {
        throwIfAborted(signal);
        return !i.pinned;
      });
      if (searchEnd === -1) searchEnd = this.history.length;
    } else {
      // 非 pinned 从第一个非 pinned 开始
      searchStart = this.history.findIndex((i) => {
        throwIfAborted(signal);
        return !i.pinned;
      });
      if (searchStart === -1) searchStart = this.history.length;
    }

    const targetVal = this.getSortValue(item);
    let low = searchStart;
    let high = searchEnd;

    while (low < high) {
      throwIfAborted(signal);
      const mid = (low + high) >> 1;
      const midVal = this.getSortValue(this.history[mid]);
      const shouldGoLeft = isDesc ? midVal <= targetVal : midVal >= targetVal;

      if (shouldGoLeft) {
        high = mid;
      } else {
        low = mid + 1;
      }
    }

    return low;
  }

  /**
   * 检查指定位置的元素是否需要重新定位
   * 考虑 pinned 区域边界和排序字段值
   */
  private shouldReposition(index: number): boolean {
    const item = this.history[index];
    const val = this.getSortValue(item);
    const isDesc = this.sortConfig.order === 'desc';

    if (index > 0) {
      const prev = this.history[index - 1];
      // 检查 pinned 边界：非 pinned 不应在 pinned 前面
      if (!item.pinned && prev.pinned) return false; // 这是正确的位置
      if (item.pinned && !prev.pinned) return true; // pinned 应在前面
      const prevVal = this.getSortValue(prev);
      if (isDesc ? prevVal < val : prevVal > val) return true;
    }

    if (index < this.history.length - 1) {
      const next = this.history[index + 1];
      // 检查 pinned 边界
      if (item.pinned && !next.pinned) return false; // 这是正确的位置
      if (!item.pinned && next.pinned) return true; // 非 pinned 不应在 pinned 前面
      const nextVal = this.getSortValue(next);
      if (isDesc ? nextVal > val : nextVal < val) return true;
    }

    return false;
  }

  /**
   * 对内部数组执行全量排序（pinned 项始终在前）
   */
  private sortHistory(signal?: AbortSignal): void {
    const { field, order } = this.sortConfig;
    this.history.sort((a, b) => {
      throwIfAborted(signal);
      // pinned 优先
      const aPinned = a.pinned ? 1 : 0;
      const bPinned = b.pinned ? 1 : 0;
      if (aPinned !== bPinned) {
        return bPinned - aPinned;
      }

      let compareResult = 0;
      switch (field) {
        case 'timestamp':
          compareResult = a.timestamp - b.timestamp;
          break;
        case 'lastAccessed':
          compareResult = (a.lastAccessed || a.timestamp) - (b.lastAccessed || b.timestamp);
          break;
        case 'useCount':
          compareResult = (a.useCount || 0) - (b.useCount || 0);
          break;
        case 'size':
          compareResult = (a.size || 0) - (b.size || 0);
          break;
      }
      return order === 'desc' ? -compareResult : compareResult;
    });
  }

  /**
   * 设置变更回调（由 HistoryService 注册，负责向所有订阅者分发通知）
   */
  public setOnChangeCallback(callback: HistoryChangeCallback | null): void {
    this.onChangeCallback = callback;
  }

  private notifyChange(item: HistoryItem, action: HistoryChangeAction): void {
    if (!this.onChangeCallback) {
      return;
    }

    // 浅拷贝，避免 store 中的旧引用和新通知指向同一对象导致比较失效
    this.pendingChanges.push({ items: [{ ...item }], action });

    if (this.pendingChanges.length >= HistoryStorage.NOTIFY_BATCH_SIZE) {
      this.flushPendingChanges();
      return;
    }

    if (!this.notifyTimer) {
      this.notifyTimer = setTimeout(() => {
        this.flushPendingChanges();
      }, HistoryStorage.NOTIFY_DELAY_MS);
    }
  }

  /**
   * 立即批量通知变更
   */
  private notifyChangeBatch(
    items: HistoryItem[],
    action: HistoryChangeAction,
    source?: 'pull'
  ): void {
    if (!this.onChangeCallback) return;
    // 浅拷贝，避免 store 中的旧引用和新通知指向同一对象导致比较失效
    const copied = items.map((item) => ({ ...item }));
    try {
      if (source) {
        this.onChangeCallback(copied, action, source);
      } else {
        this.onChangeCallback(copied, action);
      }
    } catch (error) {
      console.error('[HistoryStorage] Error in change callback:', error);
    }
  }

  /**
   * 刷新待处理的变更通知
   */
  private flushPendingChanges(): void {
    if (this.notifyTimer) {
      clearTimeout(this.notifyTimer);
      this.notifyTimer = null;
    }

    if (this.pendingChanges.length === 0) return;

    // 按操作类型分组
    const groupedChanges = new Map<HistoryChangeAction, HistoryItem[]>();
    for (const change of this.pendingChanges) {
      const existing = groupedChanges.get(change.action) || [];
      existing.push(...change.items);
      groupedChanges.set(change.action, existing);
    }

    // 通知每个分组
    if (this.onChangeCallback) {
      for (const [action, items] of groupedChanges) {
        try {
          this.onChangeCallback(items, action);
        } catch (error) {
          console.error('[HistoryStorage] Error in change callback:', error);
        }
      }
    }

    this.pendingChanges = [];
  }

  /**
   * 初始化历史记录存储
   */
  public async initialize(signal?: AbortSignal): Promise<void> {
    await this.withHistoryLock(() => {}, signal);
  }

  /** 从初始化、读取到写盘和发出通知，每个本地操作独占一次许可。 */
  private async withHistoryLock<T>(
    operation: () => T | Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    await this.access.acquire(...(signal ? [signal] : []));
    try {
      throwIfAborted(signal);
      if (!this.initialized) {
        await this.initializeStorage(signal);
      }
      throwIfAborted(signal);
      if (this.sortConfig !== this.requestedSort) {
        this.sortConfig = this.requestedSort;
        this.sortHistory(signal);
      }
      return await operation();
    } finally {
      if (this.hasPendingEdits) {
        this.initialized = false;
        this.hasPendingEdits = false;
      }
      this.access.release();
    }
  }

  private async refreshHistoryLimit(): Promise<void> {
    const { maxHistoryItems } = await configService.getConfig();
    if (maxHistoryItems === 0 || maxHistoryItems >= 10) {
      this.maxHistorySize = maxHistoryItems;
    }
  }

  private async initializeStorage(signal?: AbortSignal): Promise<void> {
    try {
      await this.refreshHistoryLimit();
      throwIfAborted(signal);
      this.history = await this.database.load();
      throwIfAborted(signal);
      this.sortHistory(signal);
      this.initialized = true;
      this.cleanupOrphanedData().catch((error) => {
        console.error('[HistoryStorage] Failed to cleanup orphaned data on startup:', error);
      });
    } catch (error) {
      // 读取/迁移失败绝不能标记为空库，否则后续写入和清理会破坏原数据。
      console.error('[HistoryStorage] Failed to initialize:', error);
      throw error;
    }
  }

  /** 读取与历史数据一起持久化的同步游标。 */
  public async getLastSyncTime(
    signal?: AbortSignal,
    capabilities?: HistoryCapabilities
  ): Promise<number | null> {
    return this.withHistoryLock(() => this.database.getLastSyncTime(capabilities), signal);
  }

  /** 将当前历史和同步游标原子提交；null 表示下次重新全量拉取。 */
  public async setLastSyncTime(
    time: number | null,
    signal?: AbortSignal,
    capabilities?: HistoryCapabilities
  ): Promise<void> {
    return this.withHistoryLock(() => this.saveHistory(time, signal, capabilities), signal);
  }

  /**
   * 保存历史记录
   */
  private async saveHistory(
    lastSyncTime?: number | null,
    signal?: AbortSignal,
    capabilities?: HistoryCapabilities
  ): Promise<void> {
    try {
      await this.database.save(this.history, lastSyncTime, signal, capabilities);
      this.hasPendingEdits = false;
    } catch (error) {
      const cancelled = error instanceof Error && error.name === 'AbortError';
      if (!cancelled) {
        console.error('[HistoryStorage] Failed to save history:', error);
      }
      this.initialized = false;
      throw error;
    }
  }

  /** 同一目录的保存依次执行，前一次提交后再判断能否复用附件。 */
  public async addItemWithAttachment(
    item: HistoryItem,
    prepare: () => Promise<string | { createdUri: string }>,
    signal?: AbortSignal
  ): Promise<HistoryItem> {
    const pending = { ...item };
    const profileId = getProfileId(item.type, item.profileHash);
    return this.withPendingAttachment(pending, () =>
      withAttachmentWrite(
        profileId,
        async () => {
          const existing = await this.getItem(pending.profileHash, signal);
          const attachment =
            recordedAttachmentUri(existing, pending.type, pending.size) ?? (await prepare());
          if (typeof attachment === 'string') {
            pending.fileUri = attachment;
            return await this.addItem(pending, signal);
          }
          pending.fileUri = attachment.createdUri;
          try {
            return await this.addItem(pending, signal);
          } catch (error) {
            // 回滚后仍持有附件写锁。未删除的记录可以继续使用本次补回的完整文件。
            await this.withHistoryLock(() => {
              const target = canonicalAttachmentPath(attachment.createdUri);
              if (!target) {
                return;
              }
              const referenced = this.history.some(
                (entry) => !entry.isDeleted && canonicalAttachmentPath(entry.fileUri) === target
              );
              if (!referenced) {
                getExistingFile(attachment.createdUri)?.delete();
              }
            }).catch((cleanupError) => {
              console.warn('[HistoryStorage] Failed to clean up import:', cleanupError);
            });
            throw error;
          }
        },
        signal
      )
    );
  }

  /** 从准备或复用已有附件到提交记录，保护本次操作使用的目录。 */
  public async withPendingAttachment<T>(
    item: Pick<HistoryItem, 'type' | 'profileHash'>,
    use: () => Promise<T>,
    cachedUri?: string
  ): Promise<T> {
    const pending = {
      directory: getProfileId(item.type, item.profileHash).toLowerCase(),
      cachedDirectory: cachedUri
        ? referencedAttachmentDirectory(cachedUri, historyCleanupRoot())?.toLowerCase()
        : undefined,
    };
    this.pendingAttachments.add(pending);
    try {
      return await use();
    } finally {
      this.pendingAttachments.delete(pending);
    }
  }

  /**
   * 添加历史记录
   */
  public async addItem(item: HistoryItem, signal?: AbortSignal): Promise<HistoryItem> {
    return this.withHistoryLock(async () => {
      const processedItem = { ...item };
      const existingIndex = this.findHistoryIndex(item.profileHash, signal);
      if (item.hasData && item.fileUri && item.dataName) {
        const recordedUri = recordedAttachmentUri(
          this.history[existingIndex],
          item.type,
          item.size
        );
        if (recordedUri) {
          processedItem.fileUri = recordedUri;
        } else {
          const directory = getHistoryFileDir(item.type, item.profileHash);
          const target = new File(directory, item.dataName);
          const source = getExistingFile(item.fileUri);
          if (!source) {
            throw new Error('History attachment source is missing: ' + item.fileUri);
          }
          if (source.uri !== target.uri) {
            if (!directory.exists) {
              directory.create();
            }
            if (target.exists) {
              target.delete();
            }
            await source.move(target);
          }
          processedItem.fileUri = target.uri;
        }
      }

      this.hasPendingEdits = true;
      let removed: HistoryItem[] = [];
      let action: 'add' | 'update';
      let resultItem: HistoryItem;

      if (existingIndex >= 0) {
        // 更新现有记录 - 参照桌面客户端 AddLocalProfile 逻辑
        const existing = this.history[existingIndex];

        // 如果现有记录没有 text 但新记录有，则更新 text
        const text = !existing.text && processedItem.text ? processedItem.text : existing.text;

        // 如果记录之前是软删除状态，需要恢复并触发同步
        const wasDeleted = existing.isDeleted === true;

        resultItem = {
          ...existing,
          text,
          fileUri: processedItem.fileUri ?? existing.fileUri,
          size: attachmentByteSize(processedItem.type, processedItem.size) ?? existing.size,
          localClipboardHash: processedItem.localClipboardHash ?? existing.localClipboardHash,
          isDeleted: false,
          lastModified: Date.now(),
          lastAccessed: Date.now(),
          version: existing.version + 1,
          syncStatus: wasDeleted ? HistorySyncStatus.LocalOnly : HistorySyncStatus.NeedSync,
        };

        // 从旧位置移除，重新插入到正确位置
        this.history.splice(existingIndex, 1);
        const updateIdx = this.findInsertIndex(resultItem, signal);
        this.history.splice(updateIdx, 0, resultItem);
        action = 'update';
      } else {
        // 添加新记录，二分插入到正确位置
        resultItem = {
          ...processedItem,
          timestamp: processedItem.timestamp || Date.now(),
        };
        const insertIdx = this.findInsertIndex(resultItem, signal);
        this.history.splice(insertIdx, 0, resultItem);
        action = 'add';

        // 清理超出数量的记录（仅清理 LocalOnly 状态的记录）
        removed = await this.takeExcessItems(this.maxHistorySize, signal);
      }

      throwIfAborted(signal);
      await this.saveHistory(undefined, signal);
      this.notifyRemoved(removed);
      this.notifyChange(resultItem, action);
      await this.deleteHistoryFiles(removed);
      return resultItem;
    }, signal);
  }

  /**
   * 批量添加历史记录
   */
  public async addItems(items: HistoryItem[], signal?: AbortSignal): Promise<void> {
    return this.withHistoryLock(async () => {
      const addedItems: HistoryItem[] = [];
      const updatedItems: HistoryItem[] = [];

      await forEachInBatches(items, signal, (item) => {
        this.hasPendingEdits = true;
        const existingIndex = this.findHistoryIndex(item.profileHash, signal);

        if (existingIndex >= 0) {
          // 更新现有记录 - 参照桌面客户端 AddLocalProfile 逻辑
          const existing = this.history[existingIndex];
          const text = !existing.text && item.text ? item.text : existing.text;

          // 如果记录之前是软删除状态，需要恢复并触发同步
          const wasDeleted = existing.isDeleted === true;

          const updatedItem = {
            ...existing,
            text,
            fileUri: item.fileUri ?? existing.fileUri,
            localClipboardHash: item.localClipboardHash ?? existing.localClipboardHash,
            isDeleted: false,
            lastModified: Date.now(),
            lastAccessed: Date.now(),
            version: wasDeleted ? existing.version + 1 : existing.version,
            syncStatus: wasDeleted ? HistorySyncStatus.NeedSync : existing.syncStatus,
          };
          // 从旧位置移除，重新插入到正确位置
          this.history.splice(existingIndex, 1);
          const updateIdx = this.findInsertIndex(updatedItem, signal);
          this.history.splice(updateIdx, 0, updatedItem);
          updatedItems.push(updatedItem);
        } else {
          const newItem = {
            ...item,
            timestamp: item.timestamp || Date.now(),
          };
          const insertIdx = this.findInsertIndex(newItem, signal);
          this.history.splice(insertIdx, 0, newItem);
          addedItems.push(newItem);
        }
      });

      // 清理超出数量的记录（仅清理 LocalOnly 状态的记录）
      const removed = await this.takeExcessItems(this.maxHistorySize, signal);
      throwIfAborted(signal);
      await this.saveHistory();
      this.notifyRemoved(removed);

      // 通知变更
      if (addedItems.length > 0) {
        this.notifyChangeBatch(addedItems, 'add');
      }
      if (updatedItems.length > 0) {
        this.notifyChangeBatch(updatedItems, 'update');
      }
      await this.deleteHistoryFiles(removed);
    }, signal);
  }

  /**
   * 根据 profileHash 获取历史记录
   */
  public async getItem(profileHash: string, signal?: AbortSignal): Promise<HistoryItem | null> {
    return this.withHistoryLock(
      () => this.history[this.findHistoryIndex(profileHash, signal)] ?? null,
      signal
    );
  }

  /** 在存储锁内读取发送快照，不持有后续编辑可能修改的对象。 */
  public async getSyncSnapshot(
    profileHash: string,
    signal: AbortSignal
  ): Promise<HistoryItem | null> {
    return this.withHistoryLock(() => {
      const item = this.history[this.findHistoryIndex(profileHash, signal)];
      return item ? { ...item, tags: item.tags?.slice() } : null;
    }, signal);
  }

  /**
   * 按文件字节哈希查找图片或文件。指定附件类型时，只返回本地仍有原件的记录。
   */
  public async getItemByLocalHash(
    localClipboardHash: string,
    signal?: AbortSignal,
    attachmentType?: 'Image' | 'File'
  ): Promise<HistoryItem | null> {
    return this.withHistoryLock(() => {
      return (
        this.history.find((item) => {
          throwIfAborted(signal);
          if (item.isDeleted || !compareHash(item.localClipboardHash, localClipboardHash)) {
            return false;
          }
          if (!attachmentType) {
            return item.type === 'Image' || item.type === 'File';
          }
          if (item.type !== attachmentType || !item.dataName) {
            return false;
          }
          return !!recordedAttachmentUri(item, attachmentType);
        }) || null
      );
    }, signal);
  }

  /**
   * 获取所有历史记录（排除软删除）
   */
  public async getAllItems(signal?: AbortSignal): Promise<HistoryItem[]> {
    return this.withHistoryLock(
      () => this.filterHistory((item) => !item.isDeleted, signal),
      signal
    );
  }

  /** 获取所有历史记录（包括软删除）。 */
  public async getAllItemsIncludingDeleted(signal?: AbortSignal): Promise<HistoryItem[]> {
    return this.withHistoryLock(() => this.filterHistory(() => true, signal), signal);
  }

  private async filterHistory(
    matches: (item: HistoryItem) => boolean,
    signal?: AbortSignal
  ): Promise<HistoryItem[]> {
    const selected: HistoryItem[] = [];
    await forEachInBatches(this.history, signal, (item) => {
      if (matches(item)) {
        selected.push(item);
      }
    });
    return selected;
  }

  /**
   * 获取分页历史记录（排除软删除）
   */
  public async getItems(
    page: number = 1,
    pageSize: number = 20,
    signal?: AbortSignal
  ): Promise<HistoryItem[]> {
    return this.withHistoryLock(async () => {
      const visibleItems = await this.filterHistory((item) => !item.isDeleted, signal);
      const start = (page - 1) * pageSize;
      const end = start + pageSize;

      return visibleItems.slice(start, end);
    }, signal);
  }

  /**
   * 搜索和过滤历史记录（排除软删除）
   * 注意：已移除分页参数，返回全部符合条件的记录，由虚拟列表处理性能
   */
  public async searchItems(
    filter?: HistoryFilter,
    sort?: HistorySort,
    signal?: AbortSignal
  ): Promise<{ items: HistoryItem[]; total: number }> {
    return this.withHistoryLock(async () => {
      const keyword = filter?.keyword?.toLowerCase();
      const filtered = await this.filterHistory((item) => {
        if (item.isDeleted || (filter?.type?.length && !filter.type.includes(item.type))) {
          return false;
        }
        if (
          (filter?.startDate && item.timestamp < filter.startDate) ||
          (filter?.endDate && item.timestamp > filter.endDate)
        ) {
          return false;
        }
        if (
          keyword &&
          !item.text.toLowerCase().includes(keyword) &&
          !item.dataName?.toLowerCase().includes(keyword)
        ) {
          return false;
        }
        return (
          (!filter?.starredOnly || item.starred === true) &&
          (!filter?.syncedOnly || item.synced === true) &&
          (!filter?.pinnedOnly || item.pinned === true) &&
          (!filter?.localOnly || isLocalFileReady(item)) &&
          (!filter?.syncStatus?.length || filter.syncStatus.includes(item.syncStatus))
        );
      }, signal);

      // 应用排序（置顶记录始终在顶部）
      filtered.sort((a, b) => {
        throwIfAborted(signal);
        // 置顶记录优先
        const aPinned = a.pinned ? 1 : 0;
        const bPinned = b.pinned ? 1 : 0;
        if (aPinned !== bPinned) {
          return bPinned - aPinned;
        }

        // 然后按指定字段排序
        if (sort) {
          let compareResult = 0;

          switch (sort.field) {
            case 'timestamp':
              compareResult = a.timestamp - b.timestamp;
              break;
            case 'useCount':
              compareResult = (a.useCount || 0) - (b.useCount || 0);
              break;
            case 'size':
              compareResult = (a.size || 0) - (b.size || 0);
              break;
            case 'lastAccessed':
              compareResult = (a.lastAccessed || a.timestamp) - (b.lastAccessed || b.timestamp);
              break;
          }

          return sort.order === 'desc' ? -compareResult : compareResult;
        }

        // 默认按时间倒序
        return b.timestamp - a.timestamp;
      });

      // 分页已移除，返回全部符合条件的记录（浅拷贝，避免外部持有内部数组的对象引用）
      const items: HistoryItem[] = [];
      await forEachInBatches(filtered, signal, (item) => items.push({ ...item }));
      return { items, total: items.length };
    }, signal);
  }

  /**
   * 更新历史记录项
   */
  public async updateItem(
    profileHash: string,
    updates: Partial<HistoryItem>,
    signal?: AbortSignal
  ): Promise<void> {
    await this.applyItemUpdate(profileHash, updates, signal);
  }

  /** 在同一把存储锁内核对发送快照并写回，保留请求期间发生的新编辑。 */
  public async tryApplySyncResponse(
    sent: HistoryItem,
    updates: Partial<HistoryItem>,
    signal: AbortSignal
  ): Promise<boolean> {
    return this.applyItemUpdate(sent.profileHash, updates, signal, sent);
  }

  private async applyItemUpdate(
    profileHash: string,
    updates: Partial<HistoryItem>,
    signal?: AbortSignal,
    sent?: HistoryItem
  ): Promise<boolean> {
    return this.withHistoryLock(async () => {
      const index = this.findHistoryIndex(profileHash, signal);
      const current = this.history[index];
      if (!current) {
        if (sent) {
          return false;
        }
        throw new Error(`History item not found: ${profileHash}`);
      }
      if (sent && !matchesSyncSnapshot(current, sent)) {
        return false;
      }
      // 下载完成时，等待存储锁期间记录可能已被软删除。
      const attachesToDeletedItem =
        current.isDeleted && updates.fileUri && updates.isDeleted !== false;
      if (attachesToDeletedItem) {
        throw abortError();
      }
      const filteredUpdates = Object.fromEntries(
        Object.entries(updates).filter(([, value]) => value !== undefined)
      );
      const updatedItem = { ...current, ...filteredUpdates };
      const deleteAttachment = !!sent && updates.isDeleted === true;
      if (deleteAttachment) {
        updatedItem.fileUri = undefined;
      }
      this.hasPendingEdits = true;
      this.history[index] = updatedItem;
      if (this.shouldReposition(index)) {
        this.history.splice(index, 1);
        this.history.splice(this.findInsertIndex(updatedItem, signal), 0, updatedItem);
      }
      await this.saveHistory();
      if (deleteAttachment) {
        await this.cleanSoftDeletedAttachments([current]);
      }
      this.notifyChange(updatedItem, 'update');
      return true;
    }, signal);
  }

  /** 拉取、SignalR 和首次上传确认共用桌面端的版本判定；在存储锁内读当前记录并提交。 */
  public async mergeRemoteHistory(
    records: RemoteHistoryItem[],
    signal: AbortSignal,
    {
      sent,
      capabilities,
      source,
    }: {
      sent?: HistoryItem;
      capabilities?: HistoryCapabilities;
      source?: 'pull';
    } = {}
  ): Promise<void> {
    await this.withHistoryLock(async () => {
      const positions = new Map<string, number>();
      if (records.length === 1) {
        const key = hashKey(records[0].profileHash);
        const index = this.findHistoryIndex(key, signal);
        if (index >= 0) {
          positions.set(key, index);
        }
      } else {
        await forEachInBatches(this.history, signal, (item, index) => {
          positions.set(hashKey(item.profileHash), index);
        });
      }
      const added = new Set<string>();
      const changed = new Map<string, HistoryItem>();
      const deletedFiles = new Map<string, HistoryItem>();
      let reorder = false;
      await forEachInBatches(records, signal, (remote) => {
        const key = hashKey(remote.profileHash);
        const index = positions.get(key);
        if (index === undefined) {
          if (sent || remote.isDeleted) {
            return;
          }
          this.hasPendingEdits = true;
          positions.set(key, this.history.length);
          const newItem = {
            ...remote,
            starred: remote.starred ?? false,
            pinned: remote.pinned ?? false,
            isDeleted: false,
          };
          this.history.push(newItem);
          added.add(key);
          changed.set(key, newItem);
          reorder = true;
          return;
        }
        const current = this.history[index];
        if (sent) {
          const sameRecord =
            current.type === sent.type && Object.is(current.timestamp, sent.timestamp);
          if (!sameRecord) {
            return;
          }
        }
        // 本地更新时保留已递增的版本用于 PATCH。平局或远端较新时采用远端属性。
        const localWins = compareHistoryVersions(current, remote.version, remote.lastModified) > 0;
        let next: HistoryItem;
        if (localWins) {
          // 即使本地字段未知，也不采纳迟到的旧值。PATCH 省略未知字段，由回执补齐。
          next = { ...current, syncStatus: HistorySyncStatus.NeedSync };
        } else {
          const firstDeletion = remote.isDeleted && !current.isDeleted;
          const undatedDeletion = firstDeletion && !remote.lastModified;
          next = {
            ...current,
            version: remote.version,
            lastModified: undatedDeletion ? 0 : remote.lastModified || current.lastModified,
            lastAccessed: undatedDeletion ? Date.now() : current.lastAccessed,
            title: remote.title ?? current.title,
            tags: remote.tags ?? current.tags,
            starred: remote.starred ?? current.starred,
            pinned: remote.pinned ?? current.pinned,
            isDeleted: remote.isDeleted ?? current.isDeleted,
            syncStatus: HistorySyncStatus.Synced,
            fileUri: remote.isDeleted ? undefined : current.fileUri,
          };
        }
        // 服务器升级后，只补传其声明支持但尚未知的非空字段，沿用当前版本。
        if (!next.isDeleted && needsMetadataBackfill(next, remote, capabilities)) {
          next.syncStatus = HistorySyncStatus.NeedSync;
        }
        // 保留本地文件定位信息，仅合并同步属性。
        next.text = current.text || remote.text;
        const sameFlags =
          next.starred === current.starred &&
          next.pinned === current.pinned &&
          next.isDeleted === current.isDeleted;
        const sameContent = next.fileUri === current.fileUri && next.text === current.text;
        if (sameFlags && sameContent && matchesSyncSnapshot(current, next)) {
          return;
        }
        const orderChanged =
          next.pinned !== current.pinned || next.lastAccessed !== current.lastAccessed;
        if (orderChanged) {
          reorder = true;
        }
        if (next.isDeleted && !localWins) {
          deletedFiles.set(key, current);
        } else if (!next.isDeleted) {
          deletedFiles.delete(key);
        }
        this.hasPendingEdits = true;
        this.history[index] = next;
        changed.set(key, next);
      });
      if (!changed.size) {
        return;
      }
      if (reorder) {
        this.sortHistory(signal);
      }
      const removed = added.size ? await this.takeExcessItems(this.maxHistorySize, signal) : [];
      throwIfAborted(signal);
      await this.saveHistory(undefined, signal);
      this.flushPendingChanges();
      this.notifyRemoved(removed);
      const newItems: HistoryItem[] = [];
      const updatedItems: HistoryItem[] = [];
      for (const [key, item] of changed) {
        (added.has(key) ? newItems : updatedItems).push(item);
      }
      if (newItems.length) {
        this.notifyChangeBatch(newItems, 'add');
      }
      if (updatedItems.length) {
        this.notifyChangeBatch(updatedItems, 'update', source);
      }
      await this.cleanSoftDeletedAttachments([...deletedFiles.values()]);
      await this.deleteHistoryFiles(removed);
    }, signal);
  }

  /**
   * 批量更新历史记录项
   */
  public async updateItems(
    updates: { profileHash: string; updates: Partial<HistoryItem> }[],
    signal?: AbortSignal
  ): Promise<void> {
    return this.withHistoryLock(async () => {
      const updatedItems: HistoryItem[] = [];

      await forEachInBatches(updates, signal, ({ profileHash, updates: itemUpdates }) => {
        const index = this.findHistoryIndex(profileHash, signal);

        if (index >= 0) {
          this.hasPendingEdits = true;
          this.history[index] = {
            ...this.history[index],
            ...itemUpdates,
          };
          updatedItems.push(this.history[index]);
        }
      });

      throwIfAborted(signal);
      if (updatedItems.length > 0) {
        await this.saveHistory();
        this.notifyChangeBatch(updatedItems, 'update');
      }
    }, signal);
  }

  /**
   * 删除历史记录关联的物理文件
   * 公共方法，供软删除、物理删除和同步服务复用
   * @param type 记录类型
   * @param profileHash 记录hash
   * @returns 是否成功删除（文件存在且删除成功）
   */
  public static async deleteHistoryFile(
    type: string,
    profileHash: string,
    signal?: AbortSignal
  ): Promise<boolean> {
    throwIfAborted(signal);
    if (!type || !profileHash) {
      return false;
    }

    try {
      await deleteHistoryFileDir(type, profileHash);
      console.log('[HistoryStorage] History file deleted:', type, profileHash);
      return true;
    } catch (error) {
      console.error('[HistoryStorage] Failed to delete history file:', type, profileHash, error);
      return false;
    }
  }

  /**
   * 软删除历史记录项
   * 标记为已删除，保留记录用于同步，30天后物理删除
   */
  public async softDeleteItem(profileHash: string, signal?: AbortSignal): Promise<void> {
    return this.withHistoryLock(async () => {
      const index = this.findHistoryIndex(profileHash, signal);

      if (index >= 0) {
        const item = this.history[index];

        // 更新为软删除状态，清空 fileUri
        this.history[index] = {
          ...item,
          isDeleted: true,
          lastModified: Date.now(),
          version: item.version + 1,
          syncStatus: HistorySyncStatus.NeedSync,
          fileUri: undefined,
        };

        await this.saveHistory();
        await this.cleanSoftDeletedAttachments([item]);
        this.notifyChange(this.history[index], 'update');
      }
    }, signal);
  }

  /**
   * 批量软删除历史记录项
   */
  public async softDeleteItems(profileHashes: string[], signal?: AbortSignal): Promise<void> {
    return this.withHistoryLock(async () => {
      const now = Date.now();
      const updatedItems: HistoryItem[] = [];
      const selected = new Set(
        profileHashes.map((hash) => {
          throwIfAborted(signal);
          return hashKey(hash);
        })
      );

      try {
        for (let i = 0; i < this.history.length; i++) {
          if (signal && i > 0 && i % HISTORY_BATCH_SIZE === 0) {
            await nativeSleep(1, signal);
          }
          throwIfAborted(signal);
          const item = this.history[i];
          if (!item.isDeleted && selected.has(hashKey(item.profileHash))) {
            this.history[i] = {
              ...item,
              isDeleted: true,
              lastModified: now,
              version: (item.version || 0) + 1,
              syncStatus: HistorySyncStatus.NeedSync,
              fileUri: undefined,
            };
            updatedItems.push(this.history[i]);
          }
        }
      } finally {
        // 即使后续批次被取消，仍提交已处理的记录，再清理对应附件。
        if (updatedItems.length > 0) {
          await this.saveHistory();
          await this.cleanSoftDeletedAttachments(updatedItems);
          this.notifyChangeBatch(updatedItems, 'update');
        }
      }
    }, signal);
  }

  /** 提交软删除后保留正在被重新添加的附件，其余附件立即清理。 */
  private async cleanSoftDeletedAttachments(items: HistoryItem[]): Promise<void> {
    const cleanupSignal = new AbortController().signal;
    for (const [index, item] of items.entries()) {
      if (index > 0 && index % DIRECTORY_DELETE_BATCH_SIZE === 0) {
        await nativeSleep(1, cleanupSignal);
      }
      const directory = getProfileId(item.type, item.profileHash).toLowerCase();
      if (!this.hasPendingAttachment(directory)) {
        await HistoryStorage.deleteHistoryFile(item.type, item.profileHash);
      }
    }
  }

  /**
   * 物理删除历史记录项（用于孤儿数据清理和过期软删除清理）
   */
  public async physicalDeleteItem(profileHash: string, signal?: AbortSignal): Promise<void> {
    return this.withHistoryLock(async () => {
      const index = this.findHistoryIndex(profileHash, signal);

      if (index >= 0) {
        const item = this.history[index];
        this.history.splice(index, 1);
        await this.saveHistory();

        this.notifyChange(item, 'delete');

        // 删除本地文件
        await HistoryStorage.deleteHistoryFile(item.type, item.profileHash);
      }
    }, signal);
  }

  /**
   * 批量物理删除历史记录项（一次性保存，减少IO）
   */
  public async physicalDeleteItems(
    profileHashes: string[],
    signal?: AbortSignal
  ): Promise<HistoryItem[]> {
    return this.withHistoryLock(
      () => this.physicalDeleteItemsLocked(profileHashes, signal),
      signal
    );
  }

  private async physicalDeleteItemsLocked(
    profileHashes: string[],
    signal?: AbortSignal
  ): Promise<HistoryItem[]> {
    const hashSet = new Set(
      profileHashes.map((h) => {
        throwIfAborted(signal);
        return h.toLowerCase();
      })
    );
    return this.physicalDeleteHashesLocked(hashSet, signal);
  }

  private async physicalDeleteHashesLocked(
    hashSet: Set<string>,
    signal?: AbortSignal
  ): Promise<HistoryItem[]> {
    const deletedItems = await this.takeMatchingItems(hashSet, signal);
    throwIfAborted(signal);

    if (deletedItems.length > 0) {
      await this.saveHistory();
      this.notifyChangeBatch(deletedItems, 'delete');

      // 删除本地文件
      await this.deleteHistoryFiles(deletedItems);
    }

    return deletedItems;
  }

  /**
   * 清理过期的软删除记录（30天后物理删除）
   */
  public async cleanupExpiredSoftDeletes(signal?: AbortSignal): Promise<number> {
    return this.withHistoryLock(async () => {
      const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
      const cutoffTime = Date.now() - THIRTY_DAYS_MS;

      const expired = new Set<string>();
      await forEachInBatches(this.history, signal, (item) => {
        const retentionStart = item.lastModified || item.lastAccessed;
        const expiredDeletion = item.isDeleted && retentionStart && retentionStart < cutoffTime;
        if (expiredDeletion) {
          expired.add(hashKey(item.profileHash));
        }
      });

      if (!expired.size) {
        return 0;
      }
      console.log(`[HistoryStorage] Cleaning up ${expired.size} expired soft-deleted records`);
      const deleted = await this.physicalDeleteHashesLocked(expired, signal);
      return deleted.length;
    }, signal);
  }

  /**
   * 获取所有软删除的记录
   */
  public async getSoftDeletedItems(signal?: AbortSignal): Promise<HistoryItem[]> {
    return this.withHistoryLock(() => this.filterHistory((item) => item.isDeleted, signal), signal);
  }

  /**
   * 恢复软删除的记录
   */
  public async restoreSoftDeletedItem(profileHash: string, signal?: AbortSignal): Promise<void> {
    return this.withHistoryLock(async () => {
      const index = this.findHistoryIndex(profileHash, signal);

      if (index >= 0 && this.history[index].isDeleted) {
        this.history[index] = {
          ...this.history[index],
          isDeleted: false,
          lastModified: Date.now(),
          version: this.history[index].version + 1,
          syncStatus: HistorySyncStatus.NeedSync,
        };

        await this.saveHistory();
        this.notifyChange(this.history[index], 'update');
      }
    }, signal);
  }

  /** 在存储锁内一次提交标题和标签，未指定的字段保持原值。 */
  public async updateMetadata(
    profileHash: string,
    changes: Pick<HistoryItem, 'title' | 'tags'>,
    signal?: AbortSignal
  ): Promise<boolean> {
    const { tags } = normalizeHistoryMetadata({ tags: changes.tags });
    return this.withHistoryLock(async () => {
      const index = this.findHistoryIndex(profileHash, signal);
      const current = this.history[index];
      if (!current || current.isDeleted) {
        return false;
      }
      const title = normalizeTitleEdit(changes.title, current.title);
      const titleChanged = title !== undefined;
      const tagsChanged = tags !== undefined && !sameTags(current.tags, tags);
      if (!titleChanged && !tagsChanged) {
        return false;
      }
      const updated = {
        ...current,
        title: title ?? current.title,
        tags: tags ?? current.tags,
        version: current.version + 1,
        lastModified: Date.now(),
        syncStatus:
          current.syncStatus === HistorySyncStatus.LocalOnly
            ? HistorySyncStatus.LocalOnly
            : HistorySyncStatus.NeedSync,
      };
      this.hasPendingEdits = true;
      this.history[index] = updated;
      await this.saveHistory(undefined, signal);
      this.notifyChange(updated, 'update');
      return true;
    }, signal);
  }

  /** 在锁内基于最新记录计算整批修改，全部校验成功后再一次性保存、通知。 */
  private updateBatch(
    profileHashes: readonly string[],
    edit: (item: HistoryItem) => Partial<Pick<HistoryItem, 'starred' | 'tags'>> | undefined,
    signal?: AbortSignal
  ): Promise<boolean> {
    const pending = new Set(profileHashes.map(hashKey));
    return this.withHistoryLock(async () => {
      const changes = new Map<number, HistoryItem>();
      const lastModified = Date.now();
      await forEachInBatches(this.history, signal, (item, index) => {
        if (item.isDeleted || !pending.delete(hashKey(item.profileHash))) {
          return;
        }
        const fields = edit(item);
        if (!fields) {
          return;
        }
        changes.set(index, {
          ...item,
          ...fields,
          lastModified,
          version: item.version + 1,
          syncStatus:
            item.syncStatus === HistorySyncStatus.LocalOnly
              ? HistorySyncStatus.LocalOnly
              : HistorySyncStatus.NeedSync,
        });
      });
      if (pending.size) {
        return false;
      }
      if (changes.size) {
        this.hasPendingEdits = true;
        for (const [index, item] of changes) {
          this.history[index] = item;
        }
        await this.saveHistory(undefined, signal);
        this.flushPendingChanges();
        this.notifyChangeBatch([...changes.values()], 'update');
      }
      return true;
    }, signal);
  }

  /** 给整批记录指定收藏状态，已经满足目标的记录不增加版本。 */
  public setStarred(profileHashes: readonly string[], starred: boolean, signal?: AbortSignal) {
    return this.updateBatch(
      profileHashes,
      (item) => (item.starred === starred ? undefined : { starred }),
      signal
    );
  }

  public editTags(
    profileHashes: readonly string[],
    add: readonly string[],
    remove: readonly string[],
    signal?: AbortSignal
  ) {
    return this.updateBatch(
      profileHashes,
      (item) => {
        const tags = editTags(item.tags, add, remove);
        return sameTags(item.tags ?? [], tags) ? undefined : { tags };
      },
      signal
    );
  }

  public toggleStar(profileHash: string, signal?: AbortSignal): Promise<boolean> {
    return this.withHistoryLock(async () => {
      const index = this.findHistoryIndex(profileHash, signal);
      const item = this.history[index];
      if (!item || item.isDeleted) {
        return false;
      }
      const starred = !item.starred;
      const updated = {
        ...item,
        starred,
        lastModified: Date.now(),
        version: item.version + 1,
        syncStatus:
          item.syncStatus === HistorySyncStatus.LocalOnly
            ? HistorySyncStatus.LocalOnly
            : HistorySyncStatus.NeedSync,
      };
      this.history[index] = updated;
      await this.saveHistory(undefined, signal);
      this.notifyChange(updated, 'update');
      return starred;
    }, signal);
  }

  /**
   * 置顶/取消置顶历史记录
   */
  public async togglePin(profileHash: string, signal?: AbortSignal): Promise<boolean> {
    return this.withHistoryLock(async () => {
      const index = this.findHistoryIndex(profileHash, signal);

      if (index >= 0) {
        const item = this.history[index];
        item.pinned = !item.pinned;
        item.lastModified = Date.now();
        item.version = item.version + 1;
        if (item.syncStatus !== HistorySyncStatus.LocalOnly) {
          item.syncStatus = HistorySyncStatus.NeedSync;
        }
        await this.saveHistory();
        this.notifyChange(item, 'update');
        return item.pinned;
      }

      return false;
    }, signal);
  }

  /**
   * 更新最后访问时间（复制记录时调用）
   * 同时检查是否需要重新定位，并触发变更通知
   */
  public async updateLastAccessed(profileHash: string, signal?: AbortSignal): Promise<void> {
    return this.withHistoryLock(async () => {
      const index = this.findHistoryIndex(profileHash, signal);

      if (index >= 0) {
        this.hasPendingEdits = true;
        this.history[index] = { ...this.history[index], lastAccessed: Date.now() };

        const updatedItem = this.history[index];
        // 检查是否需要重新定位（当按 lastAccessed 排序时）
        if (this.shouldReposition(index)) {
          const item = this.history[index];
          this.history.splice(index, 1);
          const newIdx = this.findInsertIndex(item, signal);
          this.history.splice(newIdx, 0, item);
        }

        await this.saveHistory();
        this.notifyChange(updatedItem, 'update');
      }
    }, signal);
  }

  /**
   * 更新同步状态
   */
  public async updateSyncStatus(
    profileHash: string,
    syncStatus: number,
    version?: number,
    signal?: AbortSignal
  ): Promise<void> {
    return this.withHistoryLock(async () => {
      const index = this.findHistoryIndex(profileHash, signal);

      if (index >= 0) {
        this.history[index].syncStatus = syncStatus;
        if (version !== undefined) {
          this.history[index].version = version;
        }
        await this.saveHistory();
        this.notifyChange(this.history[index], 'update');
      }
    }, signal);
  }

  /**
   * 获取需要同步的记录（syncStatus === NeedSync）
   */
  public async getNeedSyncItems(signal?: AbortSignal): Promise<HistoryItem[]> {
    return this.withHistoryLock(
      () => this.filterHistory((item) => item.syncStatus === HistorySyncStatus.NeedSync, signal),
      signal
    );
  }

  /**
   * 获取本地记录（syncStatus === LocalOnly 或 undefined）
   */
  public async getLocalOnlyItems(signal?: AbortSignal): Promise<HistoryItem[]> {
    return this.withHistoryLock(
      () =>
        this.filterHistory(
          (item) =>
            item.syncStatus === HistorySyncStatus.LocalOnly || item.syncStatus === undefined,
          signal
        ),
      signal
    );
  }

  /**
   * 获取服务器记录（isLocalFileReady === false 且 syncStatus === Synced）
   */
  public async getServerOnlyItems(signal?: AbortSignal): Promise<HistoryItem[]> {
    return this.withHistoryLock(
      () =>
        this.filterHistory(
          (item) => item.syncStatus === HistorySyncStatus.Synced && !isLocalFileReady(item),
          signal
        ),
      signal
    );
  }

  /**
   * 增加使用次数
   */
  public async incrementUseCount(profileHash: string, signal?: AbortSignal): Promise<void> {
    return this.withHistoryLock(async () => {
      const index = this.findHistoryIndex(profileHash, signal);

      if (index >= 0) {
        const item = this.history[index];
        item.useCount = (item.useCount || 0) + 1;
        await this.saveHistory();
      }
    }, signal);
  }

  /**
   * 获取历史记录数量（排除软删除）
   */
  public async getCount(signal?: AbortSignal): Promise<number> {
    return this.withHistoryLock(() => {
      return this.history.filter((item) => {
        throwIfAborted(signal);
        return !item.isDeleted;
      }).length;
    }, signal);
  }

  /**
   * 获取历史记录统计信息
   */
  public async getStats(signal?: AbortSignal): Promise<{
    total: number;
    byType: Record<string, number>;
    totalSize: number;
    starred: number;
    synced: number;
    pinned: number;
    localOnly: number;
    serverOnly: number;
  }> {
    return this.withHistoryLock(async () => {
      const stats = {
        total: this.history.length,
        byType: {} as Record<string, number>,
        totalSize: 0,
        starred: 0,
        synced: 0,
        pinned: 0,
        localOnly: 0,
        serverOnly: 0,
      };

      await forEachInBatches(this.history, signal, (item) => {
        // 按类型统计
        stats.byType[item.type] = (stats.byType[item.type] || 0) + 1;

        // 总大小
        if (item.size) {
          stats.totalSize += item.size;
        }

        // 标记数
        if (item.starred) {
          stats.starred++;
        }

        // 已同步数
        if (item.synced) {
          stats.synced++;
        }

        // 置顶数
        if (item.pinned) {
          stats.pinned++;
        }

        // 本地记录数
        if (item.syncStatus === HistorySyncStatus.LocalOnly || item.syncStatus === undefined) {
          stats.localOnly++;
        }

        // 仅服务器记录数
        if (item.syncStatus === HistorySyncStatus.Synced && !isLocalFileReady(item)) {
          stats.serverOnly++;
        }
      });

      return stats;
    }, signal);
  }

  /**
   * 清空历史记录
   */
  public async clear(signal?: AbortSignal): Promise<void> {
    return this.withHistoryLock(async () => {
      // 清空内存中的历史记录
      this.history = [];
      // 空库也必须持久化，避免重启后重新导入保留的旧版数据。
      await this.saveHistory(null);

      // 空库已经提交，必须完成目录清理。
      try {
        await initFileStorage();

        if (HISTORY_BASE_DIR.exists) {
          const entries = HISTORY_BASE_DIR.list();
          for (const entry of entries) {
            try {
              entry.delete();
            } catch (error) {
              console.error('[HistoryStorage] Failed to delete history entry:', error);
            }
          }
          console.log('[HistoryStorage] History files cleared');
        }
      } catch (error) {
        console.error('[HistoryStorage] Failed to clear history files:', error);
      }
    }, signal);
  }

  /**
   * 清空旧记录（保留最近的 N 条）
   */
  public async cleanOldItems(keepCount: number = 100, signal?: AbortSignal): Promise<number> {
    return this.withHistoryLock(async () => {
      const originalCount = this.history.length;

      if (originalCount > keepCount) {
        this.history = this.history.slice(0, keepCount);
        await this.saveHistory();
        return originalCount - keepCount;
      }

      return 0;
    }, signal);
  }

  /**
   * 设置最大历史记录大小
   */
  public setMaxHistorySize(size: number): void {
    if (size < 10) {
      throw new Error('Max history size must be at least 10');
    }
    this.maxHistorySize = size;
  }

  /**
   * 清理超出数量的记录（仅清理 LocalOnly 状态的记录）
   * @param maxCount 最大保留数量，0 表示不限制
   * @returns 删除的记录数量
   */
  public async cleanupByCount(maxCount?: number, signal?: AbortSignal): Promise<number> {
    return this.withHistoryLock(
      () => this.cleanupByCountLocked(maxCount ?? this.maxHistorySize, signal),
      signal
    );
  }

  private async cleanupByCountLocked(maxCount: number, signal?: AbortSignal): Promise<number> {
    const removed = await this.takeExcessItems(maxCount, signal);
    throwIfAborted(signal);
    if (removed.length > 0) {
      await this.saveHistory();
      this.notifyRemoved(removed);
      await this.deleteHistoryFiles(removed);
    }
    return removed.length;
  }

  /** 在同一次提交中保存新增记录和因数量上限而移除的记录。 */
  private async takeExcessItems(maxCount: number, signal?: AbortSignal): Promise<HistoryItem[]> {
    console.log(
      `[HistoryStorage] cleanupByCount called: maxCount=${maxCount}, current maxHistorySize=${this.maxHistorySize}`
    );
    const needsCleanup = maxCount > 0 && this.history.length > maxCount;
    if (!needsCleanup) {
      return [];
    }

    // 清理前取最新设置，让切换保护开关、导入配置后下一次清理立即使用新规则。
    const { protectTaggedRecords = true, protectTitledRecords = true } =
      await configService.getConfig();
    const localOnlyItems = await this.filterHistory((item) => {
      if (item.isDeleted || item.starred || item.pinned) {
        return false;
      }
      if (protectTaggedRecords && item.tags?.length) {
        return false;
      }
      if (protectTitledRecords && item.title) {
        return false;
      }
      return item.syncStatus === HistorySyncStatus.LocalOnly || item.syncStatus === undefined;
    }, signal);

    console.log(
      `[HistoryStorage] cleanupByCount: total items=${this.history.length}, localOnly items=${localOnlyItems.length}, maxCount=${maxCount}`
    );

    if (localOnlyItems.length <= maxCount) {
      console.log('[HistoryStorage] cleanupByCount skipped: no items to delete');
      return [];
    }

    localOnlyItems.sort((a, b) => {
      throwIfAborted(signal);
      return a.timestamp - b.timestamp;
    });

    const toDeleteCount = localOnlyItems.length - maxCount;
    const toDeleteHashes = new Set<string>();
    await forEachInBatches(localOnlyItems.slice(0, toDeleteCount), signal, (item) => {
      toDeleteHashes.add(hashKey(item.profileHash));
    });

    return this.takeMatchingItems(toDeleteHashes, signal);
  }

  /** 先分批筛选，响应取消后不会发布未完成的结果。 */
  private async takeMatchingItems(
    hashes: Set<string>,
    signal?: AbortSignal
  ): Promise<HistoryItem[]> {
    const removed: HistoryItem[] = [];
    const kept: HistoryItem[] = [];
    await forEachInBatches(this.history, signal, (item) => {
      if (hashes.has(hashKey(item.profileHash))) {
        removed.push(item);
      } else {
        kept.push(item);
      }
    });
    if (removed.length > 0) {
      this.hasPendingEdits = true;
      this.history = kept;
    }
    return removed;
  }

  private notifyRemoved(items: HistoryItem[]): void {
    if (items.length > 0) {
      this.notifyChangeBatch(items, 'delete');
    }
  }

  /** 对应记录已经提交删除，收尾必须删除整批附件。 */
  private async deleteHistoryFiles(items: HistoryItem[]): Promise<void> {
    for (const item of items) {
      await HistoryStorage.deleteHistoryFile(item.type, item.profileHash);
    }
  }

  /** 将可用的历史记录转为本地记录，并按当前数量限制清理。 */
  public convertToLocalRecords(signal?: AbortSignal): Promise<void> {
    return this.withHistoryLock(async () => {
      const remoteOnly: string[] = [];
      await forEachInBatches(this.history, signal, (item) => {
        if (!item.isDeleted && !isLocalFileReady(item)) {
          remoteOnly.push(item.profileHash);
        }
      });
      throwIfAborted(signal);
      if (remoteOnly.length > 0) {
        await this.physicalDeleteItemsLocked(remoteOnly, signal);
      }
      throwIfAborted(signal);

      const updated: HistoryItem[] = [];
      const converted: HistoryItem[] = [];
      await forEachInBatches(this.history, signal, (item) => {
        if (item.isDeleted || item.syncStatus === HistorySyncStatus.LocalOnly) {
          converted.push(item);
        } else {
          const local = { ...item, syncStatus: HistorySyncStatus.LocalOnly };
          updated.push(local);
          converted.push(local);
        }
      });
      throwIfAborted(signal);
      if (updated.length > 0) {
        this.history = converted;
        await this.saveHistory();
        this.notifyChangeBatch(updated, 'update');
      }
      throwIfAborted(signal);
      // 导入配置可能在关闭同步的同时修改保留上限，不能使用初始化时的旧值。
      await this.refreshHistoryLimit();
      throwIfAborted(signal);
      await this.cleanupByCountLocked(this.maxHistorySize, signal);
    }, signal);
  }

  private hasPendingAttachment(directory: string): boolean {
    for (const pending of this.pendingAttachments) {
      if (pending.directory === directory || pending.cachedDirectory === directory) {
        return true;
      }
    }
    return false;
  }

  /**
   * 清理孤儿数据（文件存在但记录不存在的数据）
   */
  public async cleanupOrphanedData(signal?: AbortSignal): Promise<number> {
    return this.withHistoryLock(async () => {
      let cleanedCount = 0;

      try {
        await initFileStorage();
        throwIfAborted(signal);

        if (!HISTORY_BASE_DIR.exists) {
          return 0;
        }

        const sweepSignal = signal ?? new AbortController().signal;
        const referenced = new Set<string>();
        await forEachInBatches(this.history, sweepSignal, (item) => {
          // 软删除已提交但附件清理中断时，重启后继续回收。
          if (!item.isDeleted || item.fileUri) {
            referenced.add(getProfileId(item.type, item.profileHash).toLowerCase());
          }
        });

        const candidates: Directory[] = [];
        await forEachInBatches(HISTORY_BASE_DIR.list(), sweepSignal, (entry) => {
          if (!(entry instanceof Directory)) {
            return;
          }
          const name = entry.name.toLowerCase();
          const managed = /^(text|image|file|group)-[a-f0-9]{64}$/.test(name);
          if (managed && !referenced.has(name)) {
            candidates.push(entry);
          }
        });
        if (candidates.length === 0) {
          return 0;
        }

        // 旧记录的实际文件路径可能和类型、哈希不同，删除前再核对一次。
        const root = historyCleanupRoot();
        await forEachInBatches(this.history, sweepSignal, (item) => {
          const directory = referencedAttachmentDirectory(item.fileUri, root);
          if (directory) {
            referenced.add(directory.toLowerCase());
          }
        });
        await forEachInBatches(
          candidates,
          sweepSignal,
          (entry) => {
            const name = entry.name.toLowerCase();
            if (referenced.has(name) || this.hasPendingAttachment(name)) {
              return;
            }
            try {
              entry.delete();
              cleanedCount++;
            } catch (error) {
              console.error(
                '[HistoryStorage] Failed to delete orphaned directory:',
                entry.uri,
                error
              );
            }
          },
          DIRECTORY_DELETE_BATCH_SIZE
        );

        if (cleanedCount > 0) {
          console.log(`[HistoryStorage] Cleaned ${cleanedCount} orphaned data directories`);
        }
      } catch (error) {
        throwIfAborted(signal);
        console.error('[HistoryStorage] Failed to cleanup orphaned data:', error);
      }

      return cleanedCount;
    }, signal);
  }
}

// 导出单例
export const historyStorage = HistoryStorage.getInstance();
