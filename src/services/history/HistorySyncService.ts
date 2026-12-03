/**
 * History Sync Service
 * 历史记录同步服务 - 核心同步逻辑
 */

import type { IHistoryAPI } from '@/api/history';
import { HistoryRecordDto, HistoryRecordUpdateDto, ProfileTypeFilter } from '@/types/history';
import { dtoToHistoryItem, historyItemToDto } from '@/utils/clipboard/convert';
import { HistoryAPINotInitializedError, SyncConflictError, RecordNotFoundError } from '@/errors';
import { HistoryStorage } from '../../storage/HistoryStorage';
import { HistoryItem, HistorySyncStatus, isLocalFileReady } from '@/types/clipboard';
import type { AppConfig } from '@/types/storage';
import { ClipboardContentType, ServerConfig } from '@/types/api';
import { getSignalRClient, type HistoryChangedEvent } from 'signalr-client';
import { historyService } from './HistoryService';
import type { HistoryChangeAction } from '@/storage/HistoryStorage';
import { configService } from '../ConfigService';
import { configStorage } from '../../storage/ConfigStorage';
import { getHistoryTransferQueue } from './HistoryTransferQueue';
import { createHistoryAPI } from '../../api/history/HistoryAPIFactory';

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
  serverConfig: ServerConfig;
  historyAPI: IHistoryAPI;
}

function sameServer(a: ServerConfig, b?: ServerConfig): boolean {
  return (
    !!b &&
    a.type === b.type &&
    a.id === b.id &&
    a.url === b.url &&
    a.username === b.username &&
    a.password === b.password
  );
}

// 短文本随历史记录自动上传。需要传文件的记录（hasData）留给用户手动上传，以节省移动流量。
function shouldAutoUploadLocalRecord(item: HistoryItem): boolean {
  const localOnly =
    item.syncStatus === HistorySyncStatus.LocalOnly || item.syncStatus === undefined;
  return localOnly && !item.hasData && !item.isDeleted;
}

export class HistorySyncService {
  private historyStorage: HistoryStorage;
  private historyAPI: IHistoryAPI | null = null;
  private initialServer: ServerConfig | null = null;
  private lastBoundServer: ServerConfig | null = null;
  private lastSyncTime: number | null = null;
  private isSyncing = false;
  private syncOperation: Promise<void> | null = null;
  private syncVersion = 0;
  private syncAbortController: AbortController | null = null;
  private reorganizeAbortController: AbortController | null = null;
  private progressCallbacks: Set<SyncProgressCallback> = new Set();
  private binding: AbortController | null = null;
  private unsubscribe?: () => void;

  constructor() {
    this.historyStorage = HistoryStorage.getInstance();
  }

  /**
   * 检查历史记录同步是否启用
   */
  private async isHistorySyncEnabled(): Promise<boolean> {
    const config = await configStorage.getConfig();
    return config?.enableHistorySync ?? false;
  }

  /**
   * 初始化同步服务
   */
  async initialize(config: HistorySyncConfig): Promise<void> {
    await this.bind(config, false);
  }

  isInitialized(): boolean {
    return this.historyAPI !== null;
  }

  /** 切服先撤销旧订阅，已开始的回调继续持有旧绑定的取消信号。 */
  private detach(): void {
    this.binding?.abort();
    this.binding = null;
    this.historyAPI = null;
    this.lastSyncTime = null;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.cancelSync();
  }

  async destroy(): Promise<void> {
    this.detach();
    await getHistoryTransferQueue().stop();
  }

  async switchServer(config: HistorySyncConfig): Promise<void> {
    await this.bind(config, true);
  }

  private async bind(config: HistorySyncConfig, fullSync: boolean): Promise<void> {
    this.detach();
    const controller = new AbortController();
    this.binding = controller;
    const { signal } = controller;
    const queue = getHistoryTransferQueue();
    signal.addEventListener('abort', () => queue.setHistoryAPI(null), { once: true });
    const server = { ...config.serverConfig };
    this.initialServer ??= server;
    const version = this.syncVersion;
    const matchesConfig = (current: AppConfig) =>
      current.enableHistorySync && sameServer(server, current.servers[current.activeServerIndex]);
    const unsubscribeConfig = configService.subscribe((current) => {
      if (!matchesConfig(current)) {
        controller.abort();
        this.historyAPI = null;
        this.cancelSync();
      }
    });
    this.unsubscribe = unsubscribeConfig;

    try {
      // 配置可能在生命周期任务读取服务器后、注册订阅前已经变化。
      const current = await configService.getConfig();
      if (signal.aborted) {
        return;
      }
      if (!matchesConfig(current)) {
        this.detach();
        return;
      }
      if (fullSync) {
        await this.historyStorage.setLastSyncTime(null, signal);
      } else {
        const lastSyncTime = await this.historyStorage.getLastSyncTime(signal);
        if (!signal.aborted) {
          this.lastSyncTime = lastSyncTime;
        }
      }
      if (signal.aborted || this.syncVersion !== version) {
        return;
      }
      this.lastBoundServer = server;
      this.historyAPI = config.historyAPI;
      const client = getSignalRClient();
      const onRemote = (event: HistoryChangedEvent) => {
        return this.handleNativeHistoryChanged(event, signal).catch((error) => {
          if (!signal.aborted) {
            console.error('[HistorySyncService] Remote history change failed:', error);
          }
        });
      };
      const onLocal = (items: HistoryItem[], action: HistoryChangeAction) =>
        this.handleLocalHistoryChanged(items, action, signal);
      client.onRemoteHistoryChanged(onRemote);
      historyService.addChangeCallback(onLocal);
      this.unsubscribe = () => {
        unsubscribeConfig();
        client.offRemoteHistoryChanged(onRemote);
        historyService.removeChangeCallback(onLocal);
      };

      queue.setHistoryAPI(config.historyAPI);
      await queue.start();
      if (fullSync) {
        // 先让旧的全量同步退出，配置刷新无需等待网络。
        const previous = this.syncOperation;
        void (async () => {
          await previous?.catch(() => {});
          if (!signal.aborted && this.syncVersion === version) {
            await this.syncAll();
          }
        })().catch((error) => {
          console.error('[HistorySyncService] Background server sync failed:', error);
        });
      }
    } catch (error) {
      if (signal.aborted) {
        return;
      }
      await this.destroy();
      throw error;
    }
  }

  /**
   * 全量同步
   */
  async syncAll(progressCallback?: SyncProgressCallback): Promise<void> {
    return this.runSync(true, progressCallback);
  }

  async syncIncremental(progressCallback?: SyncProgressCallback): Promise<void> {
    return this.runSync(false, progressCallback);
  }

  private runSync(isFullSync: boolean, progressCallback?: SyncProgressCallback): Promise<void> {
    if (this.syncOperation) return this.syncOperation;
    const operation = this.executeSync(isFullSync, progressCallback).finally(() => {
      if (this.syncOperation === operation) this.syncOperation = null;
    });
    this.syncOperation = operation;
    return operation;
  }

  private async executeSync(
    isFullSync: boolean,
    progressCallback?: SyncProgressCallback
  ): Promise<void> {
    if (this.isSyncing) {
      console.log('[HistorySyncService] Sync already in progress');
      return;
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
      if (!(await this.isHistorySyncEnabled()) || controller.signal.aborted) return;
      // 等待迁移和所有历史写入，再读取对应游标。
      await this.loadLastSyncTime(controller.signal);
      this.throwIfSyncAborted(controller.signal);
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
        await this.mergeRemoteRecords(remoteRecords, controller.signal);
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
      await this.historyStorage.setLastSyncTime(syncStartedAt, controller.signal);
      this.lastSyncTime = syncStartedAt;

      this.throwIfSyncAborted(controller.signal);
      await this.notifyProgress({ phase: 'completed', message: '同步完成' });
    } catch (error) {
      if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
        console.log('[HistorySyncService] Sync cancelled');
        await this.notifyProgress({ phase: 'error', message: '同步已取消' });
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
   * 合并远程记录到本地
   */
  private async mergeRemoteRecords(
    remoteRecords: HistoryRecordDto[],
    signal: AbortSignal,
    sent?: HistoryItem
  ): Promise<void> {
    const records = remoteRecords.map((dto) => {
      const record = dtoToHistoryItem(dto);
      if (!Number.isFinite(record.timestamp)) {
        record.timestamp = Date.now();
      }
      // 旧服务端未提供修改时间时，比较版本号。
      if (!dto.lastModified || !Number.isFinite(record.lastModified)) {
        record.lastModified = 0;
      }
      return { ...record, starred: dto.starred, pinned: dto.pinned, isDeleted: dto.isDeleted };
    });
    await this.historyStorage.mergeRemoteHistory(records, signal, sent);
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
    const remoteIds = new Set(remoteRecords.map((r) => r.hash.toLowerCase()));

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
      if (!remoteIds.has(localItem.profileHash.toLowerCase())) {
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
        if (error instanceof Error && error.name === 'AbortError') {
          throw error;
        }
        console.error(`[HistorySyncService] Failed to push record ${item.profileHash}:`, error);
        throw error;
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
        await this.uploadNewRecord(snapshot, signal);
      }
    }
  }

  /**
   * 处理同步冲突
   */
  private async handleSyncConflict(
    local: HistoryItem,
    serverRecord: HistoryRecordDto,
    signal: AbortSignal
  ): Promise<void> {
    const remoteVersion = serverRecord.version || 0;

    // 更新本地元数据，保留本地数据状态
    const applied = await this.historyStorage.tryApplySyncResponse(
      local,
      {
        text: serverRecord.text || local.text,
        starred: serverRecord.starred,
        pinned: serverRecord.pinned,
        version: remoteVersion,
        lastModified: serverRecord.lastModified
          ? new Date(serverRecord.lastModified).getTime()
          : Date.now(),
        syncStatus: HistorySyncStatus.Synced,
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
    if (signal.aborted || !(await this.isHistorySyncEnabled())) {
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

    await this.mergeRemoteRecords([{ ...remote, hash: item.profileHash }], signal, item);
  }

  /**
   * 推送记录更新到服务器（统一处理返回结果）
   * 1. 返回 OK，将本地记录标记为已同步
   * 2. 返回 404，将本地记录标记为 LocalOnly
   * 3. 返回冲突，以服务器记录为准更新本地记录，并标记为已同步
   * 4. 其他异常，原样抛出
   */
  private async pushRecordUpdate(
    item: HistoryItem,
    signal: AbortSignal,
    update: HistoryRecordUpdateDto = {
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
        await this.handleSyncConflict(item, error.serverRecord, signal);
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
    const record: HistoryRecordDto = {
      hash: event.hash,
      text: event.text,
      type: event.type as ClipboardContentType,
      hasData: event.hasData,
      size: event.size,
      starred: event.starred,
      pinned: event.pinned,
      version: event.version,
      isDeleted: event.isDeleted,
      createTime: event.createTime,
      lastModified: event.lastModified,
      lastAccessed: event.lastAccessed,
    };
    await this.mergeRemoteRecords([record], signal);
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

  /**
   * 加载上次同步时间
   */
  private async loadLastSyncTime(signal: AbortSignal): Promise<void> {
    const time = await this.historyStorage.getLastSyncTime(signal);
    this.throwIfSyncAborted(signal);
    this.lastSyncTime = time;
  }

  /** 保存失败必须传递给调用方，不能把未落盘的游标视为成功。 */
  private async saveLastSyncTime(): Promise<void> {
    await this.historyStorage.setLastSyncTime(this.lastSyncTime);
  }

  /**
   * 同步记录更新到服务器（通用方法）
   * 1. 返回 OK，将本地记录标记为已同步
   * 2. 返回 404，将本地记录标记为 LocalOnly
   * 3. 返回冲突，以服务器记录为准更新本地记录，并标记为已同步
   * 4. 其他异常，原样抛出
   */
  async syncRecordUpdate(
    type: 'Text' | 'Image' | 'File',
    hash: string,
    update: HistoryRecordUpdateDto
  ): Promise<'synced' | 'notFound' | 'conflict'> {
    const signal = this.binding?.signal;
    if (!this.historyAPI || !signal) {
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

  async ensureInitialized(serverConfig: ServerConfig): Promise<boolean> {
    if (
      this.isInitialized() &&
      this.lastBoundServer &&
      sameServer(this.lastBoundServer, serverConfig)
    ) {
      return true;
    }
    const historyAPI = createHistoryAPI(serverConfig);
    if (!historyAPI) {
      if (this.binding) {
        this.detach();
      }
      return false;
    }
    const changedDuringStartup =
      this.initialServer && !sameServer(this.initialServer, serverConfig);
    if (this.lastBoundServer || changedDuringStartup) {
      await this.switchServer({ serverConfig, historyAPI });
    } else {
      await this.initialize({ serverConfig, historyAPI });
    }
    return this.isInitialized() && this.historyAPI === historyAPI;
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

export function resetHistorySyncService(): void {
  if (historySyncServiceInstance) {
    historySyncServiceInstance.destroy();
    historySyncServiceInstance = null;
  }
}
