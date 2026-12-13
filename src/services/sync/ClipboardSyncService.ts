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

import { isSameDownload } from './clipboardTransfer';
import { clearJustSetLocalHash } from './JustSetHash';
import { AppState } from 'react-native';
import { TextConflictWindow } from './TextConflictWindow';
import { textSyncBaseline } from './TextSyncBaseline';
import { ClipboardChangeCallback } from '../../types/clipboard';
import { clipboardMonitor } from '../clipboard/ClipboardMonitor';
import { localClipboard } from '../clipboard/LocalClipboard';
import { clipboardSyncState } from './SyncState';
import { profileDtoToContent } from '@/utils/clipboard/convert';
import { getAPIClient, subscribeActiveClientChange } from '../ClientFactory';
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

  private readonly window = new TextConflictWindow(
    clipboardMonitor.snapshots,
    remoteClipboardMonitor.snapshots,
    (content, signal) => getClipboardChangedHandler().upload(content, signal),
    (content, signal) => getClipboardChangedHandler().copyWindowText(content, signal)
  );
  private config?: AppConfig;
  private awaitingMonitors = false;
  private foreground = false;

  private constructor() {
    textSyncBaseline.verifyRemote = async (content, signal) => {
      const client = await getAPIClient();
      const valid = textSyncBaseline.remoteCheckpoint();
      let changed = false;
      const onChange = () => {
        changed = true;
      };
      remoteClipboardMonitor.addCallback(onChange);
      try {
        const latest = await client.getClipboard(signal);
        if (!latest || changed || !valid()) {
          return false;
        }
        return isSameDownload(profileDtoToContent(latest), content);
      } finally {
        remoteClipboardMonitor.removeCallback(onChange);
      }
    };
    configService.subscribe((config) => {
      const switched = textSyncBaseline.select(config.servers[config.activeServerIndex]);
      this.config = config;
      const restart = this._isStarted && switched && this.foreground;
      if (restart) {
        const needsRead =
          config.autoSync && config.conflictWindowMs > 0 && config.activeServerIndex >= 0;
        this.window.open(config, this.awaitingMonitors);
        if (needsRead && !this.awaitingMonitors) {
          void clipboardMonitor.triggerCheck();
        }
      } else {
        this.window.update(config);
      }
    });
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

  /** 选服完成后、监听器开始前台检查前，由任务协调器启动计时。 */
  monitorsReady() {
    // 协调器已分发前台策略时，授权弹窗可能使 AppState 暂时处于 inactive。
    if (!this.foreground && this.config) {
      this.foreground = true;
      this.window.open(this.config);
    }
    this.awaitingMonitors = false;
    this.window.monitorsReady();
  }

  async start(coordinated = false): Promise<void> {
    if (this._isStarted) return;
    this._isStarted = true;

    const cfg = await configService.getConfig();
    textSyncBaseline.select(cfg.servers[cfg.activeServerIndex]);
    this._applyConfig(cfg);
    this.config = cfg;
    // iOS 弹窗期间远端监听可能先于 onForeground 返回，提前收集但暂不启动计时。
    const pendingForeground = coordinated && AppState.currentState === 'inactive';
    this.foreground = AppState.currentState === 'active' || pendingForeground;
    if (this.foreground && cfg.servers[cfg.activeServerIndex]) {
      this.awaitingMonitors = coordinated;
      this.window.open(cfg, coordinated);
    }
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'inactive') {
        return;
      }
      const active = state === 'active';
      if (this.foreground === active) {
        return;
      }
      this.foreground = active;
      if (active && this.config) {
        this.awaitingMonitors = coordinated;
        this.window.open(this.config, coordinated);
      } else {
        this.awaitingMonitors = false;
        this.window.cancel();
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
    this.awaitingMonitors = false;
    this.window.cancel();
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
        const defer = this.window.defer(remoteClipboardMonitor.snapshots, content);
        await getClipboardChangedHandler().processRemoteClipboardContent(content, defer);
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
      if (this.window.defer(clipboardMonitor.snapshots, content)) {
        clearJustSetLocalHash();
        getClipboardChangedHandler().setLastLocalProfileHash(content.profileHash || content.text);
        return;
      }
      getClipboardChangedHandler().handleAutoUpload(content);
    };
    clipboardMonitor.addCallback(callback);
    this._cleanups.push(() => clipboardMonitor.removeCallback(callback));
  }
}

export function getClipboardSyncService(): ClipboardSyncService {
  return ClipboardSyncService.getInstance();
}
