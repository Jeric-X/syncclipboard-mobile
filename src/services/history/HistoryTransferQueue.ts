/**
 * History Transfer Queue
 * 历史记录传输队列 - 管理数据上传/下载任务
 */

import { abortError } from '@/utils/async';
import type { HistoryRecordDto } from '@/types/history';
import { InvalidHistoryMetadataError } from './historyMetadata';
import type { IHistoryAPI } from '@/api/history';
import { HistoryAPINotInitializedError, RecordNotFoundError, SyncConflictError } from '@/errors';
import { withAttachmentWrite } from '@/storage/historyAttachmentWrite';
import { HistoryStorage } from '../../storage/HistoryStorage';
import { type ClipboardContent, isLocalFileReady } from '@/types/clipboard';
import { getHistoryFileDir } from '@/utils/fileStorage';
import {
  historyItemToContent,
  historyItemToDto,
  toRemoteHistoryItem,
} from '@/utils/clipboard/convert';
import { File } from 'expo-file-system';
import { calculateFileHash } from '@/utils/hash';
import type { ProgressDetail } from '@/types/progress';
import { compareHash, hashKey, parseProfileId } from '@/utils/clipboard/profileId';

export type TransferType = 'upload' | 'download';
export type TransferTaskStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'waitForRetry';

export type ProgressCallback = (info: ProgressDetail) => void;

export interface TransferTask {
  profileId: string;
  displayName: string;
  type: TransferType;
  status: TransferTaskStatus;
  progress: number;
  bytesTransferred: number;
  totalBytes?: number;
  createdTime: number;
  startedTime?: number;
  completedTime?: number;
  errorMessage?: string;
  failureCount: number;
  abortController: AbortController;
  userCancelled?: boolean;
  requestedByHistory?: boolean;
  externalProgressReporter?: ProgressCallback;
  awaiter: Promise<ClipboardContent>;
}

export interface TransferQueueConfig {
  maxConcurrency: number;
  maxConsecutiveFailures: number;
  retryDelayMs: number;
}

export interface TaskStatusChangedCallback {
  (task: TransferTask): void;
}

const DEFAULT_CONFIG: TransferQueueConfig = {
  maxConcurrency: 10,
  maxConsecutiveFailures: 5,
  retryDelayMs: 3000,
};

export class HistoryTransferQueue {
  private historyStorage: HistoryStorage;
  private historyAPI: IHistoryAPI | null = null;

  private pendingTasks: TransferTask[] = [];
  private executions = new Map<TransferTask, Promise<ClipboardContent>>();
  private activeTasks: Map<string, TransferTask> = new Map();
  private taskStatusCallbacks = new Map<TaskStatusChangedCallback, (() => void) | undefined>();
  private retryTimers = new Map<TransferTask, ReturnType<typeof setTimeout>>();
  private taskCompletionResolvers: WeakMap<
    TransferTask,
    { resolve: (content: ClipboardContent) => void; reject: (error: Error) => void }
  > = new WeakMap();

  private config: TransferQueueConfig;
  private isRunning = false;
  private consecutiveFailures = 0;
  private processQueuePromise: Promise<void> | null = null;
  private queueSignal: { resolve: () => void } | null = null;

  constructor(config?: Partial<TransferQueueConfig>) {
    this.historyStorage = HistoryStorage.getInstance();
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /**
   * 设置 History API
   */
  setHistoryAPI(api: IHistoryAPI | null): void {
    const replacingAPI = this.historyAPI !== null && this.historyAPI !== api;
    this.historyAPI = api;
    if (api === null || replacingAPI) {
      this.clearQueue();
    }
    this.signalQueue();
  }

  /**
   * 启动队列
   */
  async start(): Promise<void> {
    if (this.isRunning) return;

    this.isRunning = true;
    this.consecutiveFailures = 0;
    this.processQueuePromise = this.processQueueLoop();
  }

  /**
   * 停止队列
   */
  async stop(): Promise<void> {
    this.isRunning = false;

    this.clearQueue();

    // 唤醒队列处理循环
    this.signalQueue();

    if (this.processQueuePromise) {
      await this.processQueuePromise;
      this.processQueuePromise = null;
    }
  }

  /**
   * 清空队列
   */
  clearQueue(): void {
    console.log('[HistoryTransferQueue] Clearing queue');

    const tasks = new Set([
      ...this.activeTasks.values(),
      ...this.pendingTasks,
      ...this.retryTimers.keys(),
    ]);
    this.pendingTasks = [];
    this.activeTasks.clear();
    for (const timer of this.retryTimers.values()) {
      clearTimeout(timer);
    }
    this.retryTimers.clear();
    this.consecutiveFailures = 0;
    for (const task of tasks) {
      task.status = 'cancelled';
      task.abortController.abort();
      this.taskCompletionResolvers.get(task)?.reject(abortError());
      this.taskCompletionResolvers.delete(task);
      this.notifyStatusChanged(task);
    }
    for (const onCleared of this.taskStatusCallbacks.values()) {
      onCleared?.();
    }
  }

  private createTask(profileId: string, type: TransferType, displayName: string): TransferTask {
    let resolveAwaiter!: (content: ClipboardContent) => void;
    let rejectAwaiter!: (error: Error) => void;
    const awaiter = new Promise<ClipboardContent>((resolve, reject) => {
      resolveAwaiter = resolve;
      rejectAwaiter = reject;
    });
    // 后台任务可能没有等待者，主动取消时仍需结束共享 Promise。
    void awaiter.catch(() => {});
    const task: TransferTask = {
      profileId,
      type,
      displayName,
      status: 'pending',
      progress: -1,
      bytesTransferred: 0,
      createdTime: Date.now(),
      failureCount: 0,
      abortController: new AbortController(),
      awaiter,
    };
    this.taskCompletionResolvers.set(task, { resolve: resolveAwaiter, reject: rejectAwaiter });
    return task;
  }

  /** 将任务同步加入当前已绑定的队列，返回任务及本次是否复用了已有任务。 */
  enqueue(
    profileId: string,
    type: TransferType,
    displayName: string,
    immediate?: { progress?: ProgressCallback; signal?: AbortSignal }
  ): { task: TransferTask; reused: boolean } {
    const signal = immediate?.signal;
    if (signal?.aborted) {
      throw abortError();
    }
    const existing = this.findTask(profileId, type);
    const task = existing ?? this.createTask(profileId, type, displayName);
    if (!immediate) {
      task.requestedByHistory = true;
    } else if (immediate.progress) {
      task.externalProgressReporter = immediate.progress;
    }
    // 替换剪贴板时保留历史页也请求过的传输。手动取消直接走 cancelTask。
    if (signal) {
      const cancel = () => {
        if (!task.requestedByHistory && this.findTask(profileId, type) === task) {
          this.cancelTask(profileId, type);
        }
      };
      signal.addEventListener('abort', cancel, { once: true });
    }
    if (existing) {
      return { task, reused: true };
    }

    for (const retry of this.takeScheduledRetries(profileId, type)) {
      task.requestedByHistory ||= retry.requestedByHistory;
      retry.status = 'cancelled';
      this.notifyStatusChanged(retry);
    }
    if (immediate) {
      this.activeTasks.set(this.getTaskKey(profileId, type), task);
      this.notifyStatusChanged(task);
      void this.runTask(task).catch(() => {});
    } else {
      this.pendingTasks.push(task);
      this.notifyStatusChanged(task);
      this.signalQueue();
    }
    return { task, reused: false };
  }

  /** 删除前停止该记录的上传、下载和重试，并等已开始的文件操作退出。 */
  async cancelProfileTransfers(profileId: string): Promise<void> {
    const running = Array.from(this.executions)
      .filter(([task]) => compareHash(task.profileId, profileId))
      .map(([, execution]) => execution);
    this.cancelTask(profileId, 'upload');
    this.cancelTask(profileId, 'download');
    await Promise.allSettled(running);
  }

  /**
   * 取消任务
   */
  cancelTask(profileId: string, type: TransferType): boolean {
    const [retry] = this.takeScheduledRetries(profileId, type);
    const task = this.findTask(profileId, type) ?? retry;
    if (!task) {
      return false;
    }

    // 先移除再通知，允许取消后立即重试。
    this.activeTasks.delete(this.getTaskKey(profileId, type));
    const pendingIndex = this.pendingTasks.indexOf(task);
    if (pendingIndex >= 0) {
      this.pendingTasks.splice(pendingIndex, 1);
    }
    this.taskCompletionResolvers.get(task)?.reject(abortError());
    this.taskCompletionResolvers.delete(task);

    task.abortController.abort();
    task.status = 'cancelled';
    task.userCancelled = true;
    this.notifyStatusChanged(task);

    return true;
  }

  /**
   * 获取所有活动任务
   */
  getActiveTasks(): TransferTask[] {
    return Array.from(this.activeTasks.values());
  }

  /** 打开记录详情时也要恢复排队中和等待重试的任务。 */
  getProfileTask(profileId: string): TransferTask | undefined {
    return (
      this.findTask(profileId, 'download') ??
      this.findTask(profileId, 'upload') ??
      Array.from(this.retryTimers.keys()).find((task) => compareHash(task.profileId, profileId))
    );
  }

  /**
   * 获取待处理任务数量
   */
  getPendingCount(): number {
    return this.pendingTasks.length;
  }

  /**
   * 获取活动任务数量
   */
  getActiveCount(): number {
    return this.activeTasks.size;
  }

  /**
   * 添加状态变化回调
   */
  onTaskStatusChanged(callback: TaskStatusChangedCallback, onCleared?: () => void): void {
    this.taskStatusCallbacks.set(callback, onCleared);
  }

  /**
   * 移除状态变化回调
   */
  offTaskStatusChanged(callback: TaskStatusChangedCallback): void {
    this.taskStatusCallbacks.delete(callback);
  }

  /**
   * 等待所有任务完成
   */
  async waitAllTasks(signal?: AbortSignal): Promise<void> {
    while ((this.pendingTasks.length > 0 || this.activeTasks.size > 0) && !signal?.aborted) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  /**
   * 队列处理循环
   */
  private async processQueueLoop(): Promise<void> {
    while (this.isRunning) {
      // 等待信号或超时
      await this.waitForSignal(1000);

      if (!this.isRunning) break;

      // 处理待处理任务
      await this.processPendingTasks();
    }
  }

  /**
   * 处理待处理任务
   */
  private async processPendingTasks(): Promise<void> {
    while (
      this.isRunning &&
      this.historyAPI !== null &&
      this.pendingTasks.length > 0 &&
      this.activeTasks.size < this.config.maxConcurrency
    ) {
      const task = this.pendingTasks.shift()!;

      if (task.status === 'cancelled' || task.userCancelled) {
        continue;
      }

      const key = this.getTaskKey(task.profileId, task.type);
      this.activeTasks.set(key, task);

      this.runTask(task).catch((error) => {
        console.error('[HistoryTransferQueue] Task execution error:', error);
      });
    }
  }

  private runTask(task: TransferTask): Promise<ClipboardContent> {
    const execution = this.executeTask(task).finally(() => this.executions.delete(task));
    this.executions.set(task, execution);
    return execution;
  }

  /**
   * 执行任务
   */
  private async executeTask(task: TransferTask): Promise<ClipboardContent> {
    if (task.userCancelled || task.status === 'cancelled') {
      console.log(`[HistoryTransferQueue] Task was cancelled, skipping: ${task.profileId}`);
      throw new Error('Task was cancelled');
    }

    task.status = 'running';
    task.startedTime = Date.now();
    this.notifyStatusChanged(task);

    const resolver = this.taskCompletionResolvers.get(task);
    try {
      let resultContent: ClipboardContent;
      if (task.type === 'download') {
        resultContent = await withAttachmentWrite(
          task.profileId,
          () => this.executeDownloadTask(task),
          task.abortController.signal
        );
      } else {
        resultContent = await this.executeUploadTask(task);
      }

      if (task.abortController.signal.aborted) {
        throw abortError();
      }
      task.status = 'completed';
      task.completedTime = Date.now();
      task.progress = 100;
      this.consecutiveFailures = 0;

      resolver?.resolve(resultContent);
      return resultContent;
    } catch (error) {
      if (task.abortController.signal.aborted) {
        task.status = 'cancelled';
        const cancelled = abortError();
        resolver?.reject(cancelled);
        throw cancelled;
      }
      if (error instanceof Error && error.name === 'AbortError') {
        task.status = 'cancelled';
      } else if (task.userCancelled) {
        task.status = 'cancelled';
        console.log(`[HistoryTransferQueue] Task was cancelled by user: ${task.profileId}`);
      } else {
        task.status = 'failed';
        task.errorMessage = error instanceof Error ? error.message : 'Unknown error';
        task.failureCount++;
        this.consecutiveFailures++;

        console.error(
          `[HistoryTransferQueue] Task failed: ${task.profileId} (${task.type})`,
          error
        );

        // 文件组冲突后自动重试会命中远端同名记录，无法确认两份 ZIP 字节一致。
        const groupConflict =
          error instanceof SyncConflictError && error.serverRecord.type === 'Group';
        if (
          !groupConflict &&
          task.failureCount < this.config.maxConsecutiveFailures &&
          this.consecutiveFailures < this.config.maxConsecutiveFailures
        ) {
          task.status = 'waitForRetry';
          const timer = setTimeout(() => {
            this.retryTimers.delete(task);
            if (task.status === 'waitForRetry') {
              // 上一次的等待结果已经失败，重试需要自己的 Promise。
              const retry = this.createTask(task.profileId, task.type, task.displayName);
              retry.failureCount = task.failureCount;
              retry.requestedByHistory = task.requestedByHistory;
              this.pendingTasks.push(retry);
              this.notifyStatusChanged(retry);
              this.signalQueue();
            }
          }, this.config.retryDelayMs);
          this.retryTimers.set(task, timer);
        }
      }
      resolver?.reject(error instanceof Error ? error : new Error(String(error)));
      throw error;
    } finally {
      this.taskCompletionResolvers.delete(task);
      const key = this.getTaskKey(task.profileId, task.type);
      if (this.activeTasks.get(key) === task) {
        this.activeTasks.delete(key);
        this.notifyStatusChanged(task);
      }
    }
  }

  /**
   * 执行下载任务
   */
  private async executeDownloadTask(task: TransferTask): Promise<ClipboardContent> {
    const api = this.historyAPI;
    if (!api) {
      throw new HistoryAPINotInitializedError();
    }

    console.log(`[HistoryTransferQueue] ========== Execute Download Task ==========`);
    console.log(`[HistoryTransferQueue] ProfileId: ${task.profileId}`);
    console.log(`[HistoryTransferQueue] Task created: ${new Date(task.createdTime).toISOString()}`);

    const { hash, item, signal } = await this.loadTransferItem(task);

    console.log(`[HistoryTransferQueue] Item type: ${item.type}`);
    console.log(`[HistoryTransferQueue] Item text length: ${item.text.length}`);
    console.log(`[HistoryTransferQueue] Item isLocalFileReady: ${isLocalFileReady(item)}`);

    const historyDir = getHistoryFileDir(item.type, hash);
    if (!historyDir.exists) {
      historyDir.create();
    }

    const fileName = item.dataName || 'data';
    const destinationFile = new File(historyDir, fileName);
    const destinationUri = destinationFile.uri;

    console.log(`[HistoryTransferQueue] Destination directory: ${historyDir.uri}`);
    console.log(`[HistoryTransferQueue] Destination file: ${destinationUri}`);

    await api.downloadData(task.profileId, destinationUri, signal, (info) => {
      if (signal.aborted) {
        return;
      }
      task.bytesTransferred = info.bytesTransferred;
      // Group 记录的是原文件总大小，不能用来估算 ZIP 传输进度。
      const fallbackSize = item.type === 'Group' ? 0 : (item.size ?? 0);
      const totalBytes =
        Number.isFinite(info.totalBytes) && info.totalBytes > 0 ? info.totalBytes : fallbackSize;
      task.totalBytes = Number.isFinite(totalBytes) && totalBytes > 0 ? totalBytes : 0;
      task.progress =
        task.totalBytes > 0
          ? Math.min(100, Math.max(0, Math.round((info.bytesTransferred / task.totalBytes) * 100)))
          : -1;
      this.notifyStatusChanged(task);

      if (task.externalProgressReporter) {
        task.externalProgressReporter({
          progress: task.progress >= 0 ? task.progress / 100 : -1,
          bytesTransferred: task.bytesTransferred,
          totalBytes: task.totalBytes || 0,
        });
      }
    });

    if (signal.aborted) {
      throw abortError();
    }
    const localClipboardHash =
      item.type === 'Image'
        ? await calculateFileHash(destinationUri, signal)
        : item.localClipboardHash;
    await this.historyStorage.updateItem(
      hash,
      {
        fileUri: destinationUri,
        localClipboardHash,
      },
      signal
    );

    console.log(`[HistoryTransferQueue] Download task completed: ${task.profileId}`);

    return {
      ...historyItemToContent(item),
      fileUri: destinationUri,
      localClipboardHash,
    };
  }

  /** 已有记录、首次上传和并发创建冲突均按当前本地版本合并，保留附件路径。 */
  private async executeUploadTask(task: TransferTask): Promise<ClipboardContent> {
    const api = this.historyAPI;
    if (!api) {
      throw new HistoryAPINotInitializedError();
    }

    const { item: current, signal } = await this.loadTransferItem(task);
    const item = { ...current, tags: current.tags?.slice() };
    const dto = historyItemToDto(item);
    const capabilities = await api.getHistoryCapabilities(signal);
    // 附件可用时，非法元数据不应阻断剪贴板发布或触发重复文件上传。
    const mergeRecord = async (remote: HistoryRecordDto) => {
      try {
        const record = toRemoteHistoryItem(remote);
        await this.historyStorage.mergeRemoteHistory([record], signal, {
          sent: item,
          capabilities,
        });
      } catch (error) {
        if (!(error instanceof InvalidHistoryMetadataError)) {
          throw error;
        }
        console.warn('[HistoryTransferQueue] Skipped invalid metadata', task.profileId, error);
      }
    };
    const existing = await api.getRecord(task.profileId, signal).catch((error) => {
      if (error instanceof RecordNotFoundError) {
        return null;
      }
      throw error;
    });
    if (signal.aborted) {
      throw abortError();
    }
    // 短文本没有附件也可以直接合并已有记录。
    const missingAttachment = item.hasData && existing?.hasData === false;
    if (existing && !existing.isDeleted && !missingAttachment) {
      await mergeRecord(existing);
      return historyItemToContent(item);
    }
    // 仅本地的短文本直接提交记录，带附件的内容仍须具备本地文件。
    const textOnly = item.type === 'Text' && !item.hasData;
    const fileUri = textOnly ? undefined : item.fileUri;
    if (!textOnly && !fileUri) {
      throw new Error(`No file to upload: ${task.profileId}`);
    }
    let remote: HistoryRecordDto;
    try {
      const uploaded = await api.uploadRecord(dto, fileUri, signal, (info) => {
        if (signal.aborted) {
          return;
        }
        task.bytesTransferred = info.bytesTransferred;
        task.totalBytes = info.totalBytes;
        if (info.progress >= 0) {
          task.progress = Math.round(info.progress * 100);
        } else {
          task.progress = -1;
        }
        this.notifyStatusChanged(task);

        if (task.externalProgressReporter) {
          task.externalProgressReporter({
            progress: task.progress >= 0 ? task.progress / 100 : -1,
            bytesTransferred: task.bytesTransferred,
            totalBytes: task.totalBytes || 0,
          });
        }
      });
      remote = { ...uploaded, version: uploaded.version ?? dto.version };
    } catch (error) {
      if (!(error instanceof SyncConflictError)) {
        throw error;
      }
      remote = error.serverRecord;
      if (remote.isDeleted || (!textOnly && remote.hasData !== true)) {
        throw error;
      }
      // 同一文件组可以对应不同的 ZIP，不能将冲突一方的本地摘要发布为远端摘要。
      if (item.type === 'Group') {
        await mergeRecord(remote);
        throw error;
      }
    }

    if (signal.aborted) {
      throw abortError();
    }
    if (remote.isDeleted || (!textOnly && remote.hasData === false)) {
      throw new SyncConflictError('Uploaded attachment is unavailable', remote);
    }
    await mergeRecord(remote);

    return historyItemToContent(item);
  }

  private async loadTransferItem(task: TransferTask) {
    const parsed = parseProfileId(task.profileId);
    if (!parsed) {
      throw new Error(`Invalid profileId format: ${task.profileId}`);
    }
    const { hash } = parsed;
    const { signal } = task.abortController;
    const item = await this.historyStorage.getItem(hash, signal);
    if (!item) {
      throw new Error(`Item not found: ${hash}`);
    }
    if (item.isDeleted) {
      throw abortError();
    }
    return { hash, item, signal };
  }

  private takeScheduledRetries(profileId: string, type: TransferType): TransferTask[] {
    const removed: TransferTask[] = [];
    for (const [task, timer] of this.retryTimers) {
      if (compareHash(task.profileId, profileId) && task.type === type) {
        clearTimeout(timer);
        this.retryTimers.delete(task);
        removed.push(task);
      }
    }
    return removed;
  }

  private findTask(profileId: string, type: TransferType): TransferTask | undefined {
    const key = this.getTaskKey(profileId, type);
    const activeTask = this.activeTasks.get(key);
    if (activeTask) return activeTask;

    return this.pendingTasks.find((t) => compareHash(t.profileId, profileId) && t.type === type);
  }

  /**
   * 获取任务键
   */
  private getTaskKey(profileId: string, type: TransferType): string {
    return `${type}:${hashKey(profileId)}`;
  }

  /**
   * 通知状态变化
   */
  private notifyStatusChanged(task: TransferTask): void {
    for (const callback of this.taskStatusCallbacks.keys()) {
      try {
        callback(task);
      } catch (error) {
        console.error('[HistoryTransferQueue] Callback error:', error);
      }
    }
  }

  /**
   * 等待队列信号
   */
  private async waitForSignal(timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        this.queueSignal = null;
        resolve();
      }, timeoutMs);

      this.queueSignal = {
        resolve: () => {
          clearTimeout(timeout);
          this.queueSignal = null;
          resolve();
        },
      };
    });
  }

  /**
   * 发送队列信号
   */
  private signalQueue(): void {
    if (this.queueSignal) {
      this.queueSignal.resolve();
    }
  }
}

// 单例实例
let historyTransferQueueInstance: HistoryTransferQueue | null = null;

export function getHistoryTransferQueue(): HistoryTransferQueue {
  if (!historyTransferQueueInstance) {
    historyTransferQueueInstance = new HistoryTransferQueue();
  }
  return historyTransferQueueInstance;
}

export function resetHistoryTransferQueue(): void {
  if (historyTransferQueueInstance) {
    historyTransferQueueInstance.stop();
    historyTransferQueueInstance = null;
  }
}
