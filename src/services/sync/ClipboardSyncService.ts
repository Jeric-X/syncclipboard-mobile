/**
 * ClipboardSyncService
 * 管理远程剪贴板同步的回调订阅与本地自动上传。
 *
 * 职责：
 * - 订阅远程剪贴板变化通知（哈希检测、自动下载、自动复制、历史记录）
 * - 自动上传（本地剪贴板变化时触发）
 * - 通过 useClipboardSyncServiceStore 向 UI 提供状态
 *
 * 远程连接生命周期由 RemoteClipboardMonitorTask 管理。
 * 生命周期由 LongRunningTaskManager 统一控制。
 */

import { ClipboardChangeCallback } from '../../types/clipboard';
import { clipboardMonitor } from '../clipboard/ClipboardMonitor';
import { localClipboard } from '../clipboard/LocalClipboard';
import { getAutoSyncSignal } from './autoSyncPause';
import { clipboardSyncState } from './SyncState';
import { subscribeActiveClientChange } from '../ClientFactory';
import { configService } from '../ConfigService';
import type { AppConfig } from '../../types/storage';
import { remoteClipboardMonitor } from './RemoteClipboardMonitor';
import type { RemoteClipboardChangedCallback } from './RemoteClipboardMonitor';
import { historyService } from '../history/HistoryService';
import { getHistoryTransferQueue } from '../history/HistoryTransferQueue';
import { getClipboardChangedHandler } from './ClipboardChangedHandler';
import { createHistoryChangedHandler } from './historyChangedHandler';
import { createTransferQueueChangedHandler } from './historyTransferQueueChangedHandler';

class ClipboardSyncService {
  private static instance: ClipboardSyncService | null = null;

  private _isStarted = false;
  private _bgUploadEnabled = false;
  private _bgDownloadEnabled = false;
  private readonly _cleanups: Array<() => void> = [];

  private constructor() {
    // 暂停自动同步时历史传输仍可继续，附件也可能被删除。两种通知都只订阅一次。
    historyService.addChangeCallback(createHistoryChangedHandler());
    getHistoryTransferQueue().onTaskStatusChanged(createTransferQueueChangedHandler());
    // 远端复制可能在监听暂停后才完成，恢复监听时仍需识别其来源。
    localClipboard.registerRemoteCopiedCallback((content) => {
      const hash = content.profileHash || content.text;
      if (hash) {
        getClipboardChangedHandler().setLastLocalProfileHash(hash);
      }
    });
    // 同步服务暂停时，在途的远端处理仍可能继续；真实切服始终使其失效。
    subscribeActiveClientChange((client) => {
      getClipboardChangedHandler().resetLastRemoteProfileHash();
      clipboardSyncState.resetRemoteCard(client !== null);
    });
  }

  static getInstance(): ClipboardSyncService {
    if (!ClipboardSyncService.instance) {
      ClipboardSyncService.instance = new ClipboardSyncService();
    }
    return ClipboardSyncService.instance;
  }

  public isStarted(): boolean {
    return this._isStarted;
  }

  async start(): Promise<void> {
    if (this._isStarted) return;
    this._isStarted = true;

    const cfg = await configService.getConfig();
    this._applyConfig(cfg);
    this._registerBgUploadChecker();
    this._registerBgDownloadChecker();
    this._subscribeToRemoteClipboard();
    this._subscribeToClipboardChanges();
  }

  async stop(): Promise<void> {
    this._isStarted = false;
    this._cleanups.forEach((unsub) => unsub());
    this._cleanups.length = 0;
  }

  onConfigChanged(cfg: AppConfig | null): void {
    this._applyConfig(cfg);
  }

  private _applyConfig(cfg: AppConfig | null): void {
    this._bgUploadEnabled = !!cfg?.enableBackgroundUpload;
    this._bgDownloadEnabled = !!cfg?.enableBackgroundDownload;
  }

  clearSyncError(): void {
    clipboardSyncState.clearSyncError();
  }

  private _registerBgUploadChecker(): void {
    const checker = () => this._bgUploadEnabled;
    clipboardMonitor.addBackgroundRunningChecker(checker);
    this._cleanups.push(() => clipboardMonitor.removeBackgroundRunningChecker(checker));
  }

  private _registerBgDownloadChecker(): void {
    const checker = () => this._bgDownloadEnabled;
    remoteClipboardMonitor.addBackgroundRunningChecker(checker);
    this._cleanups.push(() => remoteClipboardMonitor.removeBackgroundRunningChecker(checker));
  }

  private _subscribeToRemoteClipboard(): void {
    const callback: RemoteClipboardChangedCallback = async (content) => {
      try {
        // 首份内容已可展示，不必等待旧任务收尾或新文本计算哈希。
        if (clipboardSyncState.getState().loadingRemote) {
          clipboardSyncState.setRemoteContent(content);
        }
        const signal = getAutoSyncSignal(remoteClipboardMonitor.lastReadStartedAt);
        await getClipboardChangedHandler().processRemoteClipboardContent(content, signal);
      } catch (e) {
        console.error('[ClipboardSyncService] Remote change callback error:', e);
      }
    };
    // 暂停订阅期间监听器可能已读到新服务器的内容，恢复时仍需交给空卡片。
    if (!clipboardSyncState.getState().remoteContent) {
      remoteClipboardMonitor.setLastContentHash(null);
    }
    remoteClipboardMonitor.addCallback(callback);
    this._cleanups.push(() => remoteClipboardMonitor.removeCallback(callback));
  }

  private _subscribeToClipboardChanges(): void {
    const callback: ClipboardChangeCallback = (content) => {
      const startedAt = clipboardMonitor.lastReadStartedAt;
      const handler = getClipboardChangedHandler();
      if (startedAt === undefined) {
        handler.handleAutoUpload(content);
      } else {
        handler.handleAutoUpload(content, getAutoSyncSignal(startedAt));
      }
    };
    clipboardMonitor.addCallback(callback);
    this._cleanups.push(() => clipboardMonitor.removeCallback(callback));
  }
}

export function getClipboardSyncService(): ClipboardSyncService {
  return ClipboardSyncService.getInstance();
}
