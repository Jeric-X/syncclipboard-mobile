/**
 * History Sync Service
 * 历史记录同步服务 - 核心同步逻辑
 */

import type { IHistoryAPI } from '@/api/history';
import { HistoryRecordDto, HistoryRecordUpdateDto, ProfileTypeFilter } from '@/types/history';
import {
  clipboardContentToItem,
  toRemoteHistoryItem,
  historyItemToDto,
} from '@/utils/clipboard/convert';
import {
  ConfigurationError,
  HistoryAPINotInitializedError,
  SyncConflictError,
  RecordNotFoundError,
} from '@/errors';
import { HistoryStorage } from '../../storage/HistoryStorage';
import {
  type ClipboardContent,
  HistoryItem,
  HistorySyncStatus,
  isLocalFileReady,
} from '@/types/clipboard';
import type { ISyncClipboardAPI } from '@/api/clients/APIClient';
import { SyncClipboardClient } from '@/api/clients/SyncClipboardClient';
import { ClipboardContentType } from '@/types/api';
import type { HistoryChangedEvent } from 'signalr-client';
import {
  type HistoryCapabilities,
  InvalidHistoryMetadataError,
  needsMetadataBackfill,
  normalizeHistoryMetadata,
} from './historyMetadata';
import { historyService } from './HistoryService';
import type { HistoryChangeAction, HistoryChangeCallback } from '@/storage/HistoryStorage';
import { configService } from '../ConfigService';
import {
  getHistoryTransferQueue,
  type ProgressCallback,
  type TransferType,
} from './HistoryTransferQueue';
import { abortError, subscribeToAbort, waitAsync } from '@/utils/async';
import { getProfileId, hashKey } from '@/utils/clipboard/profileId';
import { getAPIClient, subscribeActiveClientChange } from '../ClientFactory';

const MAX_TIME_DIFFERENCE_MS = 5 * 60 * 1000; // 5 分钟

export interface SyncProgress {
  phase: 'fetching' | 'merging' | 'pushing' | 'completed' | 'error';
  total?: number;
  current?: number;
  message?: string;
  error?: string;
}

export interface SyncProgressCallback {
  (progress: SyncProgress): void;
}

export interface HistorySyncConfig {
  historyAPI: IHistoryAPI & Pick<SyncClipboardClient, 'subscribeRemoteHistoryChanged'>;
}

// 短文本随历史记录自动上传。需要传文件的记录（hasData）留给用户手动上传，以节省移动流量。
function shouldAutoUploadLocalRecord(item: HistoryItem): boolean {
  const localOnly =
    item.syncStatus === HistorySyncStatus.LocalOnly || item.syncStatus === undefined;
  return localOnly && !item.hasData && !item.isDeleted;
}

function skipInvalidMetadata(error: unknown, hash: string): void {
  if (!(error instanceof InvalidHistoryMetadataError)) {
    throw error;
  }
  console.warn('[HistorySyncService] Skipped invalid history metadata', hash, error);
}

export class HistorySyncService {
  private historyStorage: HistoryStorage;
  private historyAPI: IHistoryAPI | null = null;
  private activeClient: ISyncClipboardAPI | null | undefined;
  private unsubscribeClient?: () => void;
  private unsubscribeSettings: () => void;
  private started = false;
  private enabled?: boolean;
  private queueStop?: Promise<void>;
  private initializationFailed = false;
  private selectionChanged = new AbortController();
  private historyCleared = new AbortController();
  private recordOperations = new AbortController();
  private initializing: Promise<boolean> | null = null;
  private pendingBind: Promise<boolean> | null = null;
  private lastSyncTime: number | null = null;
  private isSyncing = false;
  private syncOperationMode: 'pending' | 'full' | 'incremental' = 'pending';
  private syncOperationBinding: AbortController | null = null;
  private syncOperation: Promise<boolean> | null = null;
  private syncVersion = 0;
  private syncAbortController: AbortController | null = null;
  private reorganizeAbortController: AbortController | null = null;
  private progressCallbacks: Set<SyncProgressCallback> = new Set();
  private binding: AbortController | null = null;
  private unsubscribeHistory?: () => void;

  constructor() {
    this.historyStorage = HistoryStorage.getInstance();
    this.unsubscribeSettings = configService.subscribeModule('history', ({ enableHistorySync }) => {
      if (this.enabled === enableHistorySync) {
        return;
      }
      this.enabled = enableHistorySync;
      if (enableHistorySync) {
        this.cancelReorganize();
      }
      this.notifySelectionChanged();
      if (!this.started) {
        return;
      }
      if (enableHistorySync) {
        this.refreshBinding();
      } else {
        this.initializing = null;
        this.initializationFailed = false;
        this.pendingBind = null;
        this.detach();
        this.stopIdleQueue();
      }
    });
    this.unsubscribeClient = subscribeActiveClientChange((client) => {
      this.cancelReorganize();
      this.notifySelectionChanged();
      this.selectClient(client);
      this.refreshBinding();
    });
  }

  isRunning(): boolean {
    return this.started && !this.initializationFailed;
  }

  private refreshBinding(): void {
    if (this.started && this.enabled) {
      this.initializing = null;
      void this.ensureInitialized().catch((error) => {
        console.error('[HistorySyncService] Failed to bind active client:', error);
      });
    }
  }

  isInitialized(): boolean {
    return this.historyAPI !== null;
  }

  /** 切服先撤销旧订阅，已开始的回调继续持有旧绑定的取消信号。 */
  private detach(): void {
    this.binding?.abort();
    this.cancelRecordOperations();
    this.binding = null;
    this.historyAPI = null;
    this.lastSyncTime = null;
    this.unsubscribeHistory?.();
    this.unsubscribeHistory = undefined;
    this.cancelSync();
  }

  async destroy(): Promise<void> {
    this.started = false;
    this.unsubscribeSettings();
    this.unsubscribeClient?.();
    this.unsubscribeClient = undefined;
    this.notifySelectionChanged();
    this.initializing = null;
    this.activeClient = undefined;
    this.pendingBind = null;
    this.detach();
    await this.stopTransferQueue();
  }

  private async bind({ historyAPI }: HistorySyncConfig): Promise<boolean> {
    const controller = new AbortController();
    this.binding = controller;
    const { signal } = controller;
    const queue = getHistoryTransferQueue();
    signal.addEventListener('abort', () => queue.setHistoryAPI(null), { once: true });
    const version = this.syncVersion;

    try {
      await this.queueStop;
      if (signal.aborted) {
        return false;
      }
      const lastSyncTime = await this.historyStorage.getLastSyncTime(signal);
      if (signal.aborted) {
        return false;
      }
      this.lastSyncTime = lastSyncTime;
      if (this.syncVersion !== version) {
        this.detach();
        return false;
      }
      // 清空后继续使用当前订阅，已解绑的回调始终使用已取消的信号。
      const recordSignal = () => (signal.aborted ? signal : this.recordOperations.signal);
      const onRemote = (event: HistoryChangedEvent) => {
        const current = recordSignal();
        return this.handleNativeHistoryChanged(event, current).catch((error) => {
          if (!current.aborted) {
            console.error('[HistorySyncService] Remote history change failed:', error);
          }
        });
      };
      const unsubscribeRemote = historyAPI.subscribeRemoteHistoryChanged(onRemote);
      this.historyAPI = historyAPI;
      const onLocal: HistoryChangeCallback = (items, action, source) => {
        // 拉取后的待同步记录由 pushLocalChanges 统一处理，避免同版本并发 PATCH。
        if (source === 'pull') {
          return;
        }
        return this.handleLocalHistoryChanged(items, action, recordSignal());
      };
      historyService.addChangeCallback(onLocal);
      this.unsubscribeHistory = () => {
        unsubscribeRemote();
        historyService.removeChangeCallback(onLocal);
      };

      queue.setHistoryAPI(historyAPI);
      await queue.start();
      if (signal.aborted) {
        return false;
      }
      return true;
    } catch (error) {
      if (signal.aborted) {
        return false;
      }
      this.detach();
      await this.stopTransferQueue();
      throw error;
    }
  }

  /**
   * 全量同步
   */
  async syncAll(
    progressCallback?: SyncProgressCallback
  ): Promise<'completed' | 'cancelled' | 'unavailable'> {
    const cleared = this.historyCleared.signal;
    const completed = await this.whenReady(() => this.runSync(true, progressCallback));
    if (completed === null) {
      return cleared.aborted ? 'cancelled' : 'unavailable';
    }
    return completed ? 'completed' : 'cancelled';
  }

  async syncIncremental(progressCallback?: SyncProgressCallback): Promise<void> {
    await this.whenReady(() => this.runSync(false, progressCallback));
  }

  private runSync(isFullSync: boolean, progressCallback?: SyncProgressCallback): Promise<boolean> {
    const binding = this.binding;
    if (!binding) {
      return Promise.reject(new HistoryAPINotInitializedError());
    }
    if (this.syncOperation) {
      if (this.syncOperationBinding === binding) {
        if (isFullSync && this.syncOperationMode === 'pending') {
          this.syncOperationMode = 'full';
        }
        if (!isFullSync || this.syncOperationMode === 'full') {
          return this.syncOperation;
        }
      }
      const version = this.syncVersion;
      return this.syncOperation
        .catch(() => {})
        .then(() => {
          if (!binding.signal.aborted && this.syncVersion === version) {
            return this.runSync(isFullSync, progressCallback);
          }
          return false;
        });
    }
    this.syncOperationMode = isFullSync ? 'full' : 'pending';
    this.syncOperationBinding = binding;
    const operation = this.executeSync(progressCallback).finally(() => {
      if (this.syncOperation === operation) {
        this.syncOperation = null;
        this.syncOperationBinding = null;
      }
    });
    this.syncOperation = operation;
    return operation;
  }

  private async executeSync(progressCallback?: SyncProgressCallback): Promise<boolean> {
    if (this.isSyncing) {
      console.log('[HistorySyncService] Sync already in progress');
      return false;
    }

    if (!this.historyAPI) {
      throw new HistoryAPINotInitializedError();
    }

    this.isSyncing = true;
    const controller = new AbortController();
    this.syncAbortController = controller;

    if (progressCallback) {
      this.progressCallbacks.add(progressCallback);
    }

    try {
      if (!this.enabled || controller.signal.aborted) {
        return false;
      }
      const { needsHistoryFullSync } = await configService.getConfig();
      this.throwIfSyncAborted(controller.signal);
      const isFullSync = this.syncOperationMode === 'full' || needsHistoryFullSync;
      this.syncOperationMode = isFullSync ? 'full' : 'incremental';
      // 等待迁移和所有历史写入，再读取对应游标。
      const capabilities = await this.historyAPI.getHistoryCapabilities(controller.signal);
      this.throwIfSyncAborted(controller.signal);
      const time = await this.historyStorage.getLastSyncTime(controller.signal, capabilities);
      this.throwIfSyncAborted(controller.signal);
      this.lastSyncTime = time;
      const lastSyncTime = isFullSync ? undefined : (this.lastSyncTime ?? undefined);
      const syncStartedAt = Date.now();
      await this.notifyProgress({ phase: 'fetching', message: '校验服务器时间...' });
      await this.validateServerTime(controller.signal);

      this.throwIfSyncAborted(controller.signal);
      await this.notifyProgress({ phase: 'fetching', message: '获取远程记录...' });
      const remoteRecords = await this.fetchRemoteRecords(controller.signal, lastSyncTime);

      this.throwIfSyncAborted(controller.signal);
      if (remoteRecords.length > 0) {
        await this.notifyProgress({
          phase: 'merging',
          message: '合并记录...',
          total: remoteRecords.length,
        });
        const records = [];
        for (const dto of remoteRecords) {
          try {
            records.push(toRemoteHistoryItem(dto));
          } catch (error) {
            // 单条无效记录不改写本地版本，也不妨碍同批其他记录同步。
            skipInvalidMetadata(error, dto.hash);
          }
        }
        await this.historyStorage.mergeRemoteHistory(records, controller.signal, {
          source: 'pull',
          capabilities,
        });
      }

      if (isFullSync) {
        this.throwIfSyncAborted(controller.signal);
        await this.notifyProgress({ phase: 'merging', message: '检测孤儿数据...' });
        await this.detectOrphanData(remoteRecords, controller.signal);
      }

      this.throwIfSyncAborted(controller.signal);
      await this.notifyProgress({ phase: 'pushing', message: '推送本地变更...' });
      await this.pushLocalChanges(controller.signal);

      this.throwIfSyncAborted(controller.signal);
      await this.notifyProgress({ phase: 'pushing', message: '上传本地记录...' });
      await this.pushLocalOnlyRecords(controller.signal);

      this.throwIfSyncAborted(controller.signal);
      await this.notifyProgress({ phase: 'pushing', message: '清理过期记录...' });
      const cleanedCount = await this.historyStorage.cleanupExpiredSoftDeletes(controller.signal);
      if (cleanedCount > 0) {
        console.log(`[HistorySyncService] Cleaned ${cleanedCount} expired soft-deleted records`);
      }

      this.throwIfSyncAborted(controller.signal);
      await this.historyStorage.setLastSyncTime(syncStartedAt, controller.signal, capabilities);
      this.lastSyncTime = syncStartedAt;

      this.throwIfSyncAborted(controller.signal);
      if (needsHistoryFullSync) {
        await configService.completeHistoryFullSync(controller.signal);
        this.throwIfSyncAborted(controller.signal);
      }
      await this.notifyProgress({ phase: 'completed', message: '同步完成' });
      return true;
    } catch (error) {
      if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
        console.log('[HistorySyncService] Sync cancelled');
        await this.notifyProgress({ phase: 'error', message: '同步已取消' });
        return false;
      } else {
        console.error('[HistorySyncService] Sync failed:', error);
        await this.notifyProgress({
          phase: 'error',
          message: '同步失败',
          error: error instanceof Error ? error.message : 'Unknown error',
        });
        throw error;
      }
    } finally {
      this.isSyncing = false;
      this.syncAbortController = null;
      if (progressCallback) {
        this.progressCallbacks.delete(progressCallback);
      }
    }
  }

  private throwIfSyncAborted(signal: AbortSignal): void {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  }

  /**
   * 取消同步
   */
  cancelSync(): void {
    this.syncVersion += 1;
    if (this.syncAbortController) {
      this.syncAbortController.abort();
    }
  }

  /**
   * 取消整理
   */
  cancelReorganize(): void {
    if (this.reorganizeAbortController) {
      this.reorganizeAbortController.abort();
    }
  }

  /**
   * 取消所有操作（同步和整理）
   */
  cancelAll(): void {
    this.cancelSync();
    this.cancelReorganize();
  }

  /** 清空后撤销同步、单条记录请求及传输队列，继续监听当前服务器。 */
  cancelForHistoryClear(): void {
    this.historyCleared.abort();
    this.historyCleared = new AbortController();
    this.cancelRecordOperations();
    this.cancelReorganize();
    // 尚在绑定时没有运行中的同步，保留初始化供清空后的新请求使用。
    if (this.historyAPI) {
      this.cancelSync();
      this.syncOperationBinding = null;
    }
    getHistoryTransferQueue().clearQueue();
  }

  private cancelRecordOperations(): void {
    this.recordOperations.abort();
    this.recordOperations = new AbortController();
  }

  /**
   * 获取整理操作的 AbortController
   */
  getReorganizeAbortController(): AbortController | null {
    return this.reorganizeAbortController;
  }

  /**
   * 设置整理操作的 AbortController
   */
  setReorganizeAbortController(controller: AbortController | null): void {
    this.reorganizeAbortController = controller;
  }

  /**
   * 添加进度回调
   */
  addProgressCallback(callback: SyncProgressCallback): void {
    this.progressCallbacks.add(callback);
  }

  /**
   * 移除进度回调
   */
  removeProgressCallback(callback: SyncProgressCallback): void {
    this.progressCallbacks.delete(callback);
  }

  /**
   * 获取上次同步时间
   */
  getLastSyncTime(): number | null {
    return this.lastSyncTime;
  }

  async resetSyncCursor(): Promise<void> {
    this.lastSyncTime = null;
    await this.saveLastSyncTime();
  }

  /**
   * 是否正在同步
   */
  isSyncInProgress(): boolean {
    return this.isSyncing;
  }

  /**
   * 校验服务器时间
   */
  private async validateServerTime(signal: AbortSignal): Promise<void> {
    if (!this.historyAPI) return;

    try {
      const serverTime = await this.historyAPI.getServerTime?.(signal);
      if (serverTime) {
        const localTime = new Date();
        const diff = Math.abs(localTime.getTime() - serverTime.getTime());

        if (diff > MAX_TIME_DIFFERENCE_MS) {
          console.warn(
            `[HistorySyncService] Time difference detected: ${diff}ms. ` +
              `Local: ${localTime.toISOString()}, Server: ${serverTime.toISOString()}`
          );
          // 移动端只警告，不阻止同步
        }
      }
    } catch (error) {
      console.warn('[HistorySyncService] Failed to validate server time:', error);
      // 不阻止同步
    }
  }

  private async fetchRemoteRecords(
    signal: AbortSignal,
    modifiedAfter?: number
  ): Promise<HistoryRecordDto[]> {
    if (!this.historyAPI) return [];

    const isIncremental = modifiedAfter !== undefined;
    const progressMessage = isIncremental ? '获取增量记录' : '获取远程记录';
    const allRecords: HistoryRecordDto[] = [];
    let page = 1;
    let hasMore = true;

    while (hasMore) {
      if (signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      const queryOptions: Parameters<typeof this.historyAPI.queryRecords>[0] = {
        page,
        types: ProfileTypeFilter.All,
      };

      if (isIncremental) {
        queryOptions.modifiedAfter = new Date(modifiedAfter).toISOString();
      }

      const records = await this.historyAPI.queryRecords(queryOptions, signal);

      if (records.length === 0) {
        hasMore = false;
      } else {
        allRecords.push(...records);
        page++;

        await this.notifyProgress({
          phase: 'fetching',
          message: `${progressMessage}... (${allRecords.length} 条)`,
          current: allRecords.length,
        });
      }
    }

    console.log(
      `[HistorySyncService] ${isIncremental ? 'Incremental' : 'Total'} records fetched: ${
        allRecords.length
      }`
    );
    return allRecords;
  }

  /**
   * 检测孤儿数据
   * 本地标记为 Synced 但服务器不存在的记录，或本地无数据(isLocalFileReady=false)但服务器不存在的记录
   */
  private async detectOrphanData(
    remoteRecords: HistoryRecordDto[],
    signal: AbortSignal
  ): Promise<void> {
    const localItems = await this.historyStorage.getAllItemsIncludingDeleted(signal);
    const remoteIds = new Set(remoteRecords.map((r) => hashKey(r.hash)));

    for (const localItem of localItems) {
      if (signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      // 跳过软删除的记录（由过期清理机制处理）
      if (localItem.isDeleted) {
        continue;
      }

      // 只处理已同步的记录或本地无数据的记录
      const isSynced = localItem.syncStatus === HistorySyncStatus.Synced;
      const isServerOnly = !isLocalFileReady(localItem);

      if (!isSynced && !isServerOnly) {
        continue;
      }

      // 如果远程不存在
      if (!remoteIds.has(hashKey(localItem.profileHash))) {
        if (isServerOnly) {
          // 本地无数据，直接物理删除
          await this.historyStorage.physicalDeleteItem(localItem.profileHash, signal);
          console.log(
            `[HistorySyncService] Orphan record deleted (no local data): ${localItem.profileHash}`
          );
        } else if (isLocalFileReady(localItem)) {
          // 本地有数据，标记为 LocalOnly
          await this.historyStorage.updateSyncStatus(
            localItem.profileHash,
            HistorySyncStatus.LocalOnly,
            undefined,
            signal
          );
        } else {
          // 本地无数据，直接物理删除
          await this.historyStorage.physicalDeleteItem(localItem.profileHash, signal);
          console.log(`[HistorySyncService] Orphan record deleted: ${localItem.profileHash}`);
        }
      }
    }
  }

  /**
   * 推送本地变更到服务器
   * 注意：移动端不上传有数据的记录，只同步元数据
   */
  private async pushLocalChanges(signal: AbortSignal): Promise<void> {
    if (!this.historyAPI) return;

    const needSyncItems = await this.historyStorage.getNeedSyncItems(signal);
    let successCount = 0;
    let conflictCount = 0;
    let notFoundCount = 0;

    for (const item of needSyncItems) {
      if (signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      try {
        const snapshot = await this.historyStorage.getSyncSnapshot(item.profileHash, signal);
        if (snapshot?.syncStatus !== HistorySyncStatus.NeedSync) {
          continue;
        }
        const result = await this.pushRecordUpdate(snapshot, signal);
        if (result === 'synced') {
          successCount++;
        } else if (result === 'conflict') {
          conflictCount++;
        } else if (result === 'notFound') {
          notFoundCount++;
        }
      } catch (error) {
        skipInvalidMetadata(error, item.profileHash);
      }
    }

    console.log(
      `[HistorySyncService] Push local changes completed - Success: ${successCount}, Conflict: ${conflictCount}, Not found: ${notFoundCount}`
    );
  }

  /**
   * 补传符合自动上传条件的本地历史记录。
   */
  private async pushLocalOnlyRecords(signal: AbortSignal): Promise<void> {
    if (!this.historyAPI) return;

    const localOnlyItems = await this.historyStorage.getLocalOnlyItems(signal);

    for (const item of localOnlyItems) {
      if (!shouldAutoUploadLocalRecord(item)) {
        continue;
      }
      const snapshot = await this.historyStorage.getSyncSnapshot(item.profileHash, signal);
      if (snapshot && shouldAutoUploadLocalRecord(snapshot)) {
        try {
          await this.uploadNewRecord(snapshot, signal);
        } catch (error) {
          skipInvalidMetadata(error, item.profileHash);
        }
      }
    }
  }

  /**
   * 处理同步冲突
   */
  private async handleSyncConflict(
    local: HistoryItem,
    serverRecord: HistoryRecordDto,
    signal: AbortSignal,
    capabilities: HistoryCapabilities
  ): Promise<void> {
    const metadata = normalizeHistoryMetadata(serverRecord);
    const remoteVersion = serverRecord.version ?? local.version;
    const deleted = serverRecord.isDeleted ?? local.isDeleted;
    // 仅在冲突带回更高版本时重试缺失字段，避免部分回执触发同版本循环。
    const retry =
      !deleted &&
      remoteVersion > local.version &&
      needsMetadataBackfill(local, metadata, capabilities);

    // 更新本地元数据，保留本地数据状态
    const applied = await this.historyStorage.tryApplySyncResponse(
      local,
      {
        ...metadata,
        text: serverRecord.text || local.text,
        starred: serverRecord.starred,
        pinned: serverRecord.pinned,
        version: remoteVersion,
        lastModified: serverRecord.lastModified
          ? new Date(serverRecord.lastModified).getTime()
          : Date.now(),
        syncStatus: retry ? HistorySyncStatus.NeedSync : HistorySyncStatus.Synced,
        isDeleted: serverRecord.isDeleted,
      },
      signal
    );
    if (applied) {
      console.log(
        `[HistorySyncService] Conflict resolved for ${local.profileHash}, using server version`
      );
    }
  }

  /**
   * 处理本地历史变更
   * - NeedSync 记录：同步元数据更新到服务器
   * - 新增记录：上传到服务器（如果启用了历史记录同步）
   */
  private handleLocalHistoryChanged = async (
    items: HistoryItem[],
    action: HistoryChangeAction,
    signal: AbortSignal
  ): Promise<void> => {
    if (signal.aborted || !this.enabled) {
      return;
    }
    for (const changed of items) {
      if (signal.aborted) {
        return;
      }
      const pendingCreate = action === 'add' && shouldAutoUploadLocalRecord(changed);
      if (changed.syncStatus !== HistorySyncStatus.NeedSync && !pendingCreate) {
        continue;
      }
      try {
        const item = await this.historyStorage.getSyncSnapshot(changed.profileHash, signal);
        if (!item) {
          continue;
        }
        if (item.syncStatus === HistorySyncStatus.NeedSync) {
          await this.pushRecordUpdate(item, signal);
        } else if (action === 'add' && shouldAutoUploadLocalRecord(item)) {
          await this.uploadNewRecord(item, signal);
        }
      } catch (error) {
        if (!signal.aborted) {
          console.error(
            `[HistorySyncService] Failed to sync record ${changed.profileHash}:`,
            error
          );
        }
      }
    }
  };

  /**
   * 在服务端创建历史记录，并将服务端回执与当前本地版本合并。
   */
  private async uploadNewRecord(item: HistoryItem, signal: AbortSignal): Promise<void> {
    this.throwIfSyncAborted(signal);
    if (!this.historyAPI) return;

    const capabilities = await this.historyAPI.getHistoryCapabilities(signal);
    this.throwIfSyncAborted(signal);
    let remote: HistoryRecordDto;
    try {
      remote = await this.historyAPI.uploadRecord(historyItemToDto(item), undefined, signal);
      remote = { ...remote, version: remote.version ?? item.version };
    } catch (error) {
      if (!(error instanceof SyncConflictError)) {
        throw error;
      }
      remote = error.serverRecord;
    }

    const record = toRemoteHistoryItem({ ...remote, hash: item.profileHash });
    await this.historyStorage.mergeRemoteHistory([record], signal, { sent: item, capabilities });
  }

  /**
   * 推送记录更新到服务器（统一处理返回结果）
   * 1. 返回 OK，将本地记录标记为已同步
   * 2. 返回 404，将本地记录标记为 LocalOnly
   * 3. 冲突时采用服务器回执，若新版本仍缺少支持的字段则保留补传状态
   * 4. 其他异常，原样抛出
   */
  private async pushRecordUpdate(
    item: HistoryItem,
    signal: AbortSignal,
    update: HistoryRecordUpdateDto = {
      title: item.title,
      tags: item.tags?.slice(),
      starred: item.starred,
      pinned: item.pinned,
      isDelete: item.isDeleted,
      version: item.version,
      lastModified: item.lastModified ? new Date(item.lastModified).toISOString() : undefined,
    }
  ): Promise<'synced' | 'notFound' | 'conflict'> {
    this.throwIfSyncAborted(signal);
    if (!this.historyAPI) {
      throw new HistoryAPINotInitializedError();
    }

    const capabilities = await this.historyAPI.getHistoryCapabilities(signal);
    this.throwIfSyncAborted(signal);
    try {
      const updatedRecord = await this.historyAPI.updateRecord(
        item.type,
        item.profileHash,
        update,
        signal
      );

      await this.historyStorage.tryApplySyncResponse(
        item,
        {
          ...normalizeHistoryMetadata(updatedRecord),
          starred: updatedRecord.starred,
          pinned: updatedRecord.pinned,
          isDeleted: updatedRecord.isDeleted,
          version: updatedRecord.version,
          lastModified: updatedRecord.lastModified
            ? new Date(updatedRecord.lastModified).getTime()
            : Date.now(),
          syncStatus: HistorySyncStatus.Synced,
        },
        signal
      );
      return 'synced';
    } catch (error) {
      if (error instanceof SyncConflictError) {
        await this.handleSyncConflict(item, error.serverRecord, signal, capabilities);
        return 'conflict';
      } else if (error instanceof RecordNotFoundError) {
        await this.historyStorage.tryApplySyncResponse(
          item,
          {
            syncStatus: HistorySyncStatus.LocalOnly,
          },
          signal
        );
        return 'notFound';
      }
      throw error;
    }
  }

  /**
   * 处理 native SignalR 历史变化事件，转换为 HistoryRecordDto 并处理
   */
  private handleNativeHistoryChanged = async (
    event: HistoryChangedEvent,
    signal: AbortSignal
  ): Promise<void> => {
    if (signal.aborted) {
      return;
    }
    const capabilities = await this.historyAPI?.getHistoryCapabilities(signal);
    this.throwIfSyncAborted(signal);
    const record = toRemoteHistoryItem({ ...event, type: event.type as ClipboardContentType });
    await this.historyStorage.mergeRemoteHistory([record], signal, { capabilities });
  };

  /**
   * 通知进度
   */
  private async notifyProgress(progress: SyncProgress): Promise<void> {
    for (const callback of this.progressCallbacks) {
      try {
        callback(progress);
      } catch (error) {
        console.error('[HistorySyncService] Progress callback error:', error);
      }
    }
  }

  /** 保存失败必须传递给调用方，不能把未落盘的游标视为成功。 */
  private async saveLastSyncTime(): Promise<void> {
    await this.historyStorage.setLastSyncTime(this.lastSyncTime);
  }

  /**
   * 同步记录更新到服务器（通用方法）
   * 1. 返回 OK，将本地记录标记为已同步
   * 2. 返回 404，将本地记录标记为 LocalOnly
   * 3. 冲突时采用服务器回执，若新版本仍缺少支持的字段则保留补传状态
   * 4. 其他异常，原样抛出
   */
  async syncRecordUpdate(
    type: 'Text' | 'Image' | 'File',
    hash: string,
    update: HistoryRecordUpdateDto
  ): Promise<'synced' | 'notFound' | 'conflict'> {
    const signal = this.recordOperations.signal;
    if (!this.historyAPI || !this.binding) {
      throw new HistoryAPINotInitializedError();
    }
    const item = await this.historyStorage.getSyncSnapshot(hash, signal);
    if (!item || item.type !== type) {
      throw new RecordNotFoundError(hash);
    }
    return this.pushRecordUpdate(item, signal, update);
  }

  /**
   * 同步收藏状态到服务器
   */
  async syncStarStatus(
    type: 'Text' | 'Image' | 'File',
    hash: string,
    starred: boolean
  ): Promise<'synced' | 'notFound' | 'conflict'> {
    return this.syncRecordUpdate(type, hash, { starred });
  }

  /**
   * 同步置顶状态到服务器
   */
  async syncPinStatus(
    type: 'Text' | 'Image' | 'File',
    hash: string,
    pinned: boolean
  ): Promise<'synced' | 'notFound' | 'conflict'> {
    return this.syncRecordUpdate(type, hash, { pinned });
  }

  /**
   * 同步删除状态到服务器
   */
  async syncDeleteStatus(
    type: 'Text' | 'Image' | 'File',
    hash: string
  ): Promise<'synced' | 'notFound' | 'conflict'> {
    return this.syncRecordUpdate(type, hash, { isDelete: true });
  }

  /** 所有异步准备结束后，在同一次调用中确认绑定并提交操作。 */
  private async whenReady<T>(
    operation: () => T | Promise<T>,
    signal?: AbortSignal
  ): Promise<T | null> {
    // 切服时可等待新客户端，清空历史则必须放弃旧记录的请求。
    const cleared = this.historyCleared.signal;
    for (;;) {
      if (cleared.aborted) {
        return null;
      }
      if (signal?.aborted || !this.unsubscribeClient) {
        throw abortError();
      }
      if (this.enabled === false) {
        return null;
      }
      // 绑定失败后由下一次操作重试，已停止的历史任务保持停止。
      const pending =
        this.initializing ?? (this.initializationFailed ? this.ensureInitialized() : null);
      if (pending) {
        const selection = this.selectionChanged.signal;
        let unsubscribe: (() => void) | undefined;
        const changed = new Promise<void>((resolve) => {
          unsubscribe = subscribeToAbort([selection, signal, cleared], resolve);
        });
        try {
          await Promise.race([pending, changed]);
        } catch (error) {
          if (!selection.aborted && !cleared.aborted) {
            throw error;
          }
        } finally {
          unsubscribe?.();
        }
        continue;
      }
      if (!this.historyAPI) {
        return null;
      }
      return operation();
    }
  }

  waitUntilReady(signal?: AbortSignal): Promise<boolean> {
    return this.whenReady(() => true, signal).then(Boolean);
  }

  /** 等待当前客户端就绪，接受历史页的上传或下载请求。 */
  async enqueueTransfer(
    type: TransferType,
    item: Pick<ClipboardContent, 'type' | 'profileHash' | 'text'>,
    signal?: AbortSignal
  ): Promise<boolean> {
    const task = await this.whenReady(() => this.enqueue(type, item), signal);
    return task !== null;
  }

  private enqueue(
    type: TransferType,
    item: Pick<ClipboardContent, 'type' | 'profileHash' | 'text'>,
    immediate?: { progress?: ProgressCallback; signal?: AbortSignal }
  ) {
    if (!item.profileHash) {
      throw new Error('No profileHash in content');
    }
    const profileId = getProfileId(item.type, item.profileHash);
    return getHistoryTransferQueue().enqueue(profileId, type, item.text || profileId, immediate);
  }

  /** 等待当前历史客户端就绪，执行剪贴板数据上传或下载并返回传输结果。 */
  async executeImmediateTransfer(
    type: TransferType,
    content: ClipboardContent,
    progress?: ProgressCallback,
    signal?: AbortSignal,
    expectedClient?: SyncClipboardClient
  ): Promise<ClipboardContent> {
    if (type === 'download') {
      if (!(await this.waitUntilReady(signal))) {
        throw abortError();
      }
      if (!content.profileHash) {
        throw new Error('No profileHash in remoteContent');
      }
      try {
        const item = clipboardContentToItem(content, { syncStatus: HistorySyncStatus.NeedSync });
        await historyService.addItem(item);
      } catch (error) {
        console.error('[HistorySyncService] Failed to add history item before download:', error);
      }
    }
    const transfer = await this.whenReady(() => {
      if (expectedClient && this.historyAPI !== expectedClient) {
        throw abortError();
      }
      return this.enqueue(type, content, { progress, signal });
    }, signal);
    if (!transfer) {
      throw abortError();
    }
    // 剪贴板被替换时立即结束等待，历史页请求的传输可独立完成。
    return waitAsync(transfer.task.awaiter, signal);
  }

  ensureInitialized(): Promise<boolean> {
    if (!this.unsubscribeClient) {
      return Promise.resolve(false);
    }
    if (this.initializing) {
      return this.initializing;
    }
    this.started = true;
    const pending = this.initialize()
      .catch((error) => {
        if (this.initializing === pending) {
          this.started = false;
        }
        throw error;
      })
      .finally(() => {
        if (this.initializing === pending) {
          this.initializationFailed = !this.started;
          this.initializing = null;
        }
      });
    this.initializing = pending;
    return pending;
  }

  /** 只在启动时读取活动实例，此后的切服由 Factory 同步通知。 */
  private async initialize(): Promise<boolean> {
    if (this.enabled === undefined) {
      const settings = await configService.getModule('history');
      this.enabled ??= settings.enableHistorySync;
    }
    if (!this.started || !this.enabled) {
      return false;
    }
    if (this.activeClient === undefined) {
      const initial = await getAPIClient().catch((error) => {
        if (error instanceof ConfigurationError) {
          return null;
        }
        throw error;
      });
      if (!this.started || !this.enabled) {
        return false;
      }
      if (this.activeClient === undefined) {
        this.selectClient(initial);
      }
    }
    return this.bindActiveClient();
  }

  private notifySelectionChanged(): void {
    this.selectionChanged.abort();
    this.selectionChanged = new AbortController();
  }

  private selectClient(client: ISyncClipboardAPI | null): void {
    if (client === this.activeClient) {
      return;
    }
    const hadHistory = this.activeClient instanceof SyncClipboardClient;
    this.activeClient = client;
    this.pendingBind = null;
    this.detach();
    if (hadHistory) {
      this.stopIdleQueue();
    }
  }

  private stopIdleQueue(): void {
    void this.stopTransferQueue().catch((error) => {
      console.error('[HistorySyncService] Failed to stop transfer queue:', error);
    });
  }

  private stopTransferQueue(): Promise<void> {
    this.queueStop ??= getHistoryTransferQueue()
      .stop()
      .finally(() => {
        this.queueStop = undefined;
      });
    return this.queueStop;
  }

  private bindActiveClient(): Promise<boolean> {
    if (this.pendingBind) {
      return this.pendingBind;
    }
    if (!(this.activeClient instanceof SyncClipboardClient)) {
      return Promise.resolve(false);
    }
    if (this.historyAPI === this.activeClient) {
      return Promise.resolve(true);
    }

    const pending = this.bind({
      historyAPI: this.activeClient,
    }).finally(() => {
      if (this.pendingBind === pending) {
        this.pendingBind = null;
      }
    });
    this.pendingBind = pending;
    return pending;
  }
}

// 单例实例
let historySyncServiceInstance: HistorySyncService | null = null;

export function getHistorySyncService(): HistorySyncService {
  if (!historySyncServiceInstance) {
    historySyncServiceInstance = new HistorySyncService();
  }
  return historySyncServiceInstance;
}

export async function resetHistorySyncService(): Promise<void> {
  const service = historySyncServiceInstance;
  historySyncServiceInstance = null;
  await service?.destroy();
}
