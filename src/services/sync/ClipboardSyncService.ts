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

import { AppState } from 'react-native';
import { syncDecision } from './syncDecision';
import { ClipboardChangeCallback } from '../../types/clipboard';
import { clipboardMonitor } from '../clipboard/ClipboardMonitor';
import { localClipboard } from '../clipboard/LocalClipboard';
import { clipboardSyncState } from './SyncState';
import { subscribeActiveClientChange } from '../ClientFactory';
import { networkAutoSwitchService } from '../NetworkAutoSwitchService';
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

  private config?: AppConfig;
  private foreground = false;

  private startSyncDecision(config: AppConfig, reuseReads = false) {
    syncDecision.start(
      config,
      { local: clipboardMonitor.reads, remote: remoteClipboardMonitor.reads },
      (source, content, signal) =>
        getClipboardChangedHandler().applySyncDecision(source, content, signal),
      reuseReads
    );
  }

  /** 下拉时沿用当前判定的截止时间，未在等待时开启新一轮判定。 */
  async refreshMonitor(): Promise<void> {
    if (this.foreground && this.config && !syncDecision.waitSignal) {
      this.startSyncDecision(this.config, true);
    }
    const signal = syncDecision.waitSignal;
    await networkAutoSwitchService.ensureCurrentServer();
    if (signal?.aborted) {
      return;
    }
    await Promise.all([clipboardMonitor.triggerCheck(), remoteClipboardMonitor.refresh()]);
  }

  private constructor() {
    configService.subscribe((config) => {
      this.config = config;
      const switched = syncDecision.configure(config);
      if (switched && this.foreground && syncDecision.enabled) {
        this.startSyncDecision(config);
        // 沿用回前台的补读逻辑，旧目标的读取可能还未完成。
        clipboardMonitor.handleForeground();
      }
    });
    // 暂停自动同步时历史传输仍可继续，附件也可能被删除。两种通知都只订阅一次。
    historyService.addChangeCallback(createHistoryChangedHandler());
    getHistoryTransferQueue().onTaskStatusChanged(createTransferQueueChangedHandler());
    // 远端复制可能在监听暂停后才完成，恢复监听时仍需识别其来源。
    localClipboard.registerRemoteCopiedCallback((content) => {
      syncDecision.confirmed(content);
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
    this.config = cfg;
    this.foreground = AppState.currentState === 'active' || AppState.currentState === 'inactive';
    if (this.foreground) {
      this.startSyncDecision(cfg);
    } else {
      syncDecision.configure(cfg);
    }
    // 保留后台订阅时服务不会重启。必须先暂停，再让两个监听器执行前台检查。
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'inactive' || this.foreground === (state === 'active')) {
        return;
      }
      this.foreground = state === 'active';
      if (this.foreground && this.config) {
        this.startSyncDecision(this.config);
      } else {
        syncDecision.cancel();
      }
    });
    this._cleanups.push(() => subscription?.remove());
    this._registerBgUploadChecker();
    this._registerBgDownloadChecker();
    this._subscribeToRemoteClipboard();
    this._subscribeToClipboardChanges();
  }

  async stop(): Promise<void> {
    this._isStarted = false;
    this.foreground = false;
    syncDecision.cancel();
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
        syncDecision.onChange('remote', content);
        await getClipboardChangedHandler().processRemoteClipboardContent(content);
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
      syncDecision.onChange('local', content);
      getClipboardChangedHandler().handleAutoUpload(content);
    };
    clipboardMonitor.addCallback(callback);
    this._cleanups.push(() => clipboardMonitor.removeCallback(callback));
  }
}

export function getClipboardSyncService(): ClipboardSyncService {
  return ClipboardSyncService.getInstance();
}
