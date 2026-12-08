/**
 * Remote Clipboard Monitor
 * 远程剪贴板变化监听服务 - 管理 SignalR 或定时轮询两种模式，
 * 通过发布订阅将变化事件通知给上层（ClipboardSyncService）。
 */

import { AppState } from 'react-native';
import type { ClipboardContent } from '../../types/clipboard';
import type { ClipboardContentType, ProfileDto } from '../../types/api';
import type { ProfileChangedEvent, ConnectionState } from 'signalr-client';
import { SyncClipboardClient } from '../../api/clients/SyncClipboardClient';
import { setTimer, clearTimer } from 'native-timer';
import { getAPIClient } from '../ClientFactory';
import { profileDtoToContent } from '../../utils/clipboard/convert';
import { clipboardSyncState } from './SyncState';
import { configService } from '../ConfigService';
import { abortError, waitAsync } from '../../utils/async';
import type { NetworkAutoSwitchService } from '../NetworkAutoSwitchService';
import { DedupedOperation } from '../../utils/DedupedOperation';
import { logStartupPoint, measureStartup } from '../StartupTiming';

/** 远程剪贴板变化回调：仅在内容哈希变化时触发 */
export type RemoteClipboardChangedCallback = (content: ClipboardContent) => void;

class RemoteClipboardMonitor {
  private static _instance: RemoteClipboardMonitor | null = null;

  private serverSelection?: NetworkAutoSwitchService;
  private unsubscribeSelectionRecovery?: () => void;
  private selectionRetryTimer?: string;
  private callbacks = new Set<RemoteClipboardChangedCallback>();
  private pollingTag: string | null = null;
  private _signalRConnected = false;
  private connectionVersion = 0;
  private connecting: Promise<void> | null = null;
  private signalRClient: SyncClipboardClient | null = null;
  private unsubscribeSignalR: (() => void) | null = null;
  /** 上次触发回调时的内容哈希，用于过滤重复通知 */
  private _lastContentHash: string | null = null;
  /** 对 fetchLatest 进行去重：并发调用共享同一次请求；配置变更时通过 abort() 取消 */
  private _fetchOp = new DedupedOperation<true, ClipboardContent>(() => true);
  /**
   * 注入的后台运行检测函数集合。
   * 只要任意一个函数返回 true，后台时就继续监听而不断开。
   */
  private readonly _bgRunningCheckers: Set<() => boolean> = new Set();

  private constructor() {}

  static getInstance(): RemoteClipboardMonitor {
    if (!this._instance) this._instance = new RemoteClipboardMonitor();
    return this._instance;
  }

  /** 选服与监听器共用运行时，在建立连接或复用请求前等待当前服务器。 */
  setServerSelection(selection: NetworkAutoSwitchService): void {
    this.serverSelection = selection;
  }

  addCallback(callback: RemoteClipboardChangedCallback): void {
    this.callbacks.add(callback);
  }

  removeCallback(callback: RemoteClipboardChangedCallback): void {
    this.callbacks.delete(callback);
  }

  /**
   * 添加一个“后台运行检测函数”。
   * 只要任意一个检测函数返回 true，进入后台时就不断开连接。
   */
  addBackgroundRunningChecker(fn: () => boolean): void {
    this._bgRunningCheckers.add(fn);
  }

  removeBackgroundRunningChecker(fn: () => boolean): void {
    this._bgRunningCheckers.delete(fn);
  }

  private _isBgRunningEnabled(): boolean {
    return Array.from(this._bgRunningCheckers).some((fn) => fn());
  }

  /**
   * App 进入后台时由外部（RemoteClipboardMonitorTask.onBackground）调用。
   * 若无任何 checker 返回 true，则断开连接。
   */
  async handleBackground(): Promise<void> {
    if (!this._isBgRunningEnabled()) {
      await this.disconnect();
    }
  }

  /**
   * 同步上次已知的内容哈希。
   * Service 在主动拉取（fetchRemoteClipboard）后调用，使监听器跳过重复通知。
   */
  setLastContentHash(hash: string | null): void {
    this._lastContentHash = hash;
  }

  private notifyCallbacks(content: ClipboardContent): void {
    this.callbacks.forEach((cb) => cb(content));
  }

  /**
   * 建立远程监听（SignalR 或轮询）。
   * 并发入口复用连接和首次拉取；调用方可在后台执行，不作为运行时就绪条件。
   */
  connect(): Promise<void> {
    if (AppState.currentState === 'background' && !this._isBgRunningEnabled()) {
      return Promise.resolve();
    }
    if (this.connecting) return this.connecting;
    const version = this.connectionVersion;
    const operation = (async () => {
      try {
        await this.serverSelection?.ensureCurrentServer();
      } catch (error) {
        if (version === this.connectionVersion) {
          this.retryAfterSelectionRecovers();
        }
        throw error;
      }
      if (version !== this.connectionVersion) {
        return;
      }
      const server = await configService.getActiveServer();
      if (!server || version !== this.connectionVersion) return;
      const config = await configService.getConfig();
      if (version !== this.connectionVersion) return;
      logStartupPoint('remote.connect', { serverType: server.type });
      if (server.type === 'syncclipboard') {
        await this._connectSignalR(version);
      } else {
        // 两个无效配置之间可能没有客户端替换通知，只为可用的客户端建立轮询。
        await measureStartup('remote.getClient', () => getAPIClient());
        if (version !== this.connectionVersion) {
          return;
        }
        this._startPolling(config?.remotePollingInterval);
      }
      if (version === this.connectionVersion) await this.refresh();
    })()
      .catch((error) => {
        if (version === this.connectionVersion) {
          throw error;
        }
      })
      .finally(() => {
        if (this.connecting === operation) {
          this.connecting = null;
        }
      });
    this.connecting = operation;
    return operation;
  }

  /** 离线启动时没有轮询或 SignalR；网络恢复但服务器相同时也要重连。 */
  private retryAfterSelectionRecovers(): void {
    const selection = this.serverSelection;
    if (!selection) {
      return;
    }
    const reconnect = () => {
      this.clearSelectionRecovery();
      void this.connect().catch((error) => {
        console.error('[RemoteClipboardMonitor] Reconnect after server selection failed:', error);
      });
    };
    const scheduleRetry = () => {
      if (this.selectionRetryTimer === undefined) {
        const tag = `remote_selection_retry_${this.connectionVersion}`;
        this.selectionRetryTimer = setTimer(
          () => {
            if (this.selectionRetryTimer === tag) {
              reconnect();
            }
          },
          3000,
          tag
        );
      }
    };
    if (!this.unsubscribeSelectionRecovery) {
      this.unsubscribeSelectionRecovery = selection.subscribe(() => {
        const { phase } = selection.getState();
        if (phase === 'error') {
          scheduleRetry();
          return;
        }
        if (phase === 'detecting' || phase === 'waiting') {
          return;
        }
        reconnect();
      });
    }
    if (selection.getState().phase === 'error') {
      scheduleRetry();
    }
  }

  private clearSelectionRecovery(): void {
    this.unsubscribeSelectionRecovery?.();
    this.unsubscribeSelectionRecovery = undefined;
    if (this.selectionRetryTimer !== undefined) {
      clearTimer(this.selectionRetryTimer);
      this.selectionRetryTimer = undefined;
    }
  }

  /**
   * 前台恢复时调用：确保连接并立即触发一次内容拉取。
   * 若未连接则先重连，若已连接则直接刷新。
   * 无需区分服务器类型，内部统一处理。
   */
  async resumeAndRefresh(): Promise<void> {
    if (this.connecting || !this.isConnected()) {
      await this.connect();
      return;
    }
    await this.refresh();
  }

  /**
   * App 返回前台时由外部（RemoteClipboardMonitorTask.onForeground）调用。
   * 重新连接并刷新。
   */
  async handleForeground(): Promise<void> {
    await this.resumeAndRefresh();
  }

  /** 同步撤销旧客户端的监听与请求。切服时由 Factory 负责释放旧连接。 */
  detachClient(): void {
    this.clearSelectionRecovery();
    this.connectionVersion++;
    this.connecting = null;
    this._fetchOp.abort();
    this._fetchOp = new DedupedOperation<true, ClipboardContent>(() => true);
    this._lastContentHash = null;
    this._stopPolling();
    this._signalRConnected = false;
    this.signalRClient = null;
    this.unsubscribeSignalR?.();
    this.unsubscribeSignalR = null;
  }

  async disconnect(): Promise<void> {
    const client = this.signalRClient;
    this.detachClient();
    if (client) {
      try {
        await client.disconnectSignalR();
        console.log('[RemoteClipboardMonitor] SignalR disconnected');
      } catch {}
    }
  }

  isPolling(): boolean {
    return !!this.pollingTag;
  }

  /**
   * 检查 SignalR 是否已连接（同时验证底层客户端状态）。
   */
  isSignalRConnected(): boolean {
    if (!this._signalRConnected) return false;
    try {
      return this.signalRClient?.isSignalRConnected() ?? false;
    } catch {
      return false;
    }
  }

  isConnected(): boolean {
    return this.isPolling() || this.isSignalRConnected();
  }

  private readonly _signalRStateCallback = (state: ConnectionState): void => {
    if (state === 'DISCONNECTED') {
      clipboardSyncState.setSyncError({ title: '服务器连接断开' });
    } else if (state === 'CONNECTED') {
      clipboardSyncState.clearSyncError();
      this.refresh().catch((e) => {
        console.error('[RemoteClipboardMonitor] Post-reconnect refresh failed:', e);
      });
    }
  };

  private readonly _signalREventCallback = (event: ProfileChangedEvent): void => {
    logStartupPoint('remote.firstSignalREvent');
    try {
      const profile: ProfileDto = {
        type: event.type as ClipboardContentType,
        hash: event.hash,
        text: event.text,
        hasData: event.hasData,
        dataName: event.dataName,
        size: event.size,
      };
      const content: ClipboardContent = profileDtoToContent(profile);
      const hash = content.profileHash || content.text;
      if (hash === this._lastContentHash) return;
      this._lastContentHash = hash;
      this.notifyCallbacks(content);
    } catch (e) {
      console.error('[RemoteClipboardMonitor] Failed to convert SignalR event:', e);
    }
  };

  private _startPolling(interval?: number): void {
    if (this.pollingTag) return;
    try {
      const pollingInterval = interval ?? 3000;
      logStartupPoint('remote.pollingScheduled', { intervalMs: pollingInterval });
      const version = this.connectionVersion;
      this.pollingTag = setTimer(
        () => {
          if (version === this.connectionVersion) {
            this.fetchLatest(undefined, version).catch(() => {});
          }
        },
        pollingInterval,
        `remote_sync_poll_${version}`
      );
      console.log('[RemoteClipboardMonitor] Polling started, interval:', pollingInterval);
    } catch (e) {
      console.error('[RemoteClipboardMonitor] Failed to start polling:', e);
    }
  }

  /**
   * 立即主动拉取一次远程剪贴板并通知回调。
   * 与轮询逻辑复用同一实现，会自动跳过内容未变化的情况。
   */
  async refresh(): Promise<void> {
    const version = this.connectionVersion;
    try {
      await this.fetchLatest(undefined, version);
    } catch (e) {
      if (version !== this.connectionVersion) return;
      if (e instanceof Error && e.name === 'AbortError') return;
      console.error('[RemoteClipboardMonitor] Failed to fetch latest:', e);
      clipboardSyncState.setSyncError({ title: '服务器连接断开' });
    }
  }

  /**
   * 主动拉取最新远程剪贴板内容并返回。
   * 仅在内容哈希变化时触发回调（与 refresh 行为一致），但无论是否变化都返回内容。
   * @param signal 可选的取消信号
   * @returns 最新的远程剪贴板内容
   * @throws 无服务器连接或拉取失败时抛出异常
   */
  async fetchLatest(signal?: AbortSignal, monitorVersion?: number): Promise<ClipboardContent> {
    if (this.serverSelection) {
      await waitAsync(this.serverSelection.ensureCurrentServer(), signal);
    }
    if (monitorVersion !== undefined && monitorVersion !== this.connectionVersion) {
      throw abortError();
    }
    return this._fetchOp.execute(true, undefined, signal ?? null, async (sig) => {
      const apiClient = await measureStartup('remote.getClient', () => getAPIClient());
      if (sig.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
      const profile = await measureStartup('remote.getClipboard', () =>
        apiClient.getClipboard(sig)
      );
      if (sig.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
      if (!profile) throw new Error('No clipboard data returned');
      const content: ClipboardContent = profileDtoToContent(profile);
      logStartupPoint('remote.firstContent', { type: content.type, hasData: content.hasData });
      const hash = content.profileHash || content.text;
      if (hash !== this._lastContentHash) {
        this._lastContentHash = hash;
        this.notifyCallbacks(content);
      }
      clipboardSyncState.clearSyncError();
      return content;
    });
  }

  private _stopPolling(): void {
    if (!this.pollingTag) return;
    try {
      clearTimer(this.pollingTag);
    } catch {}
    this.pollingTag = null;
    console.log('[RemoteClipboardMonitor] Polling stopped');
  }

  private async _connectSignalR(version: number): Promise<void> {
    if (this._signalRConnected) return;
    try {
      await measureStartup('remote.connectSignalR', async () => {
        const client = await getAPIClient();
        if (version !== this.connectionVersion || !(client instanceof SyncClipboardClient)) {
          return;
        }
        const onProfile = (event: ProfileChangedEvent) => {
          if (version === this.connectionVersion) this._signalREventCallback(event);
        };
        const onState = (state: ConnectionState) => {
          if (version === this.connectionVersion) this._signalRStateCallback(state);
        };
        this.unsubscribeSignalR?.();
        this.signalRClient = client;
        this.unsubscribeSignalR = client.subscribeRemoteClipboardChanged(onProfile, onState);
        await client.connectSignalR();
        if (version === this.connectionVersion) {
          this._signalRConnected = true;
          console.log('[RemoteClipboardMonitor] SignalR connected');
        }
      });
    } catch (e) {
      if (version !== this.connectionVersion) return;
      console.error('[RemoteClipboardMonitor] Failed to connect SignalR:', e);
      clipboardSyncState.setSyncError({ title: '服务器连接断开' });
    }
  }
}

export const remoteClipboardMonitor = RemoteClipboardMonitor.getInstance();
