/**
 * Remote Clipboard Monitor
 * 远程剪贴板变化监听服务 - 管理 SignalR 或定时轮询两种模式，
 * 通过发布订阅将变化事件通知给上层（ClipboardSyncService）。
 */

import type { ClipboardContent } from '../../types/clipboard';
import type { ClipboardContentType, ProfileDto, ServerConfig } from '../../types/api';
import type { ProfileChangedEvent, ConnectionState } from 'signalr-client';
import { getSignalRClient } from 'signalr-client';
import { setTimer, clearTimer } from 'native-timer';
import { getAPIClient } from '../ClientFactory';
import { profileDtoToContent } from '../../utils/clipboard/convert';
import { clipboardSyncState } from './SyncState';
import { configService } from '../ConfigService';
import { cancelDownloadIfChanged, matchesLatestRemote } from './RemoteClipboardDownload';
import { DedupedOperation } from '../../utils/DedupedOperation';
import { logStartupPoint, measureStartup } from '../StartupTiming';

interface RemoteClipboardSnapshot {
  content: ClipboardContent;
  signal: AbortSignal;
}

/** 远程剪贴板变化回调：仅在内容哈希变化时触发 */
export type RemoteClipboardChangedCallback = (content: ClipboardContent) => void;

class RemoteClipboardMonitor {
  private static _instance: RemoteClipboardMonitor | null = null;

  private callbacks = new Set<RemoteClipboardChangedCallback>();
  private pollingTag: string | null = null;
  private _signalRConnected = false;
  private connectionVersion = 0;
  private connecting: Promise<void> | null = null;
  private unsubscribeSignalR: (() => void) | null = null;
  /** 上次触发回调时的内容哈希，用于过滤重复通知 */
  private _lastContentHash: string | null = null;
  /** 对 fetchLatest 进行去重：并发调用共享同一次请求；配置变更时通过 abort() 取消 */
  private _fetchOp = new DedupedOperation<true, RemoteClipboardSnapshot>(() => true);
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

  private latest?: { content: ClipboardContent; controller: AbortController };

  get currentContent(): ClipboardContent | undefined {
    return this.latest?.content;
  }

  get currentSignal(): AbortSignal | undefined {
    return this.latest?.controller.signal;
  }

  /** 轮询、推送和上传确认在这里发布远端内容。上传确认只更新卡片。 */
  publish(
    content: ClipboardContent,
    source: 'remote' | 'upload' = 'remote'
  ): RemoteClipboardSnapshot {
    const previous = this.currentContent;
    const changed = !!previous && !matchesLatestRemote(previous, content);
    if (!this.latest || changed) {
      this.latest?.controller.abort();
      this.latest = { content, controller: new AbortController() };
    } else if (!this.latest.content.profileHash) {
      // 无哈希时，保留本次读取的对象，不能用上次读取后本地算出的哈希证明文件相同。
      this.latest.content = content;
    }
    cancelDownloadIfChanged(content);
    const snapshot = { content, signal: this.latest.controller.signal };
    if (source === 'upload') {
      clipboardSyncState.setRemoteContent(content);
      return snapshot;
    }
    const hash = content.profileHash || content.text;
    if (hash === this._lastContentHash && !changed) return snapshot;
    this._lastContentHash = hash;
    if (!this.callbacks.size) clipboardSyncState.setRemoteContent(content);
    this.callbacks.forEach((cb) => cb(content));
    return snapshot;
  }

  /**
   * 建立远程监听（SignalR 或轮询）。
   * 并发入口复用连接和首次拉取；调用方可在后台执行，不作为运行时就绪条件。
   */
  connect(): Promise<void> {
    if (this.connecting) return this.connecting;
    const version = this.connectionVersion;
    const operation = (async () => {
      const server = await configService.getActiveServer();
      if (!server || version !== this.connectionVersion) return;
      const config = await configService.getConfig();
      if (version !== this.connectionVersion) return;
      logStartupPoint('remote.connect', { serverType: server.type });
      if (server.type === 'syncclipboard') {
        await this._connectSignalR(server, version);
      } else {
        this._startPolling(config?.remotePollingInterval);
      }
      if (version === this.connectionVersion) await this.refresh();
    })().finally(() => {
      if (this.connecting === operation) this.connecting = null;
    });
    this.connecting = operation;
    return operation;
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

  async disconnect(): Promise<void> {
    this.connectionVersion++;
    this.connecting = null;
    this._fetchOp.abort();
    this._fetchOp = new DedupedOperation<true, RemoteClipboardSnapshot>(() => true);
    this._lastContentHash = null;
    this._stopPolling();
    await this._disconnectSignalR();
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
      return getSignalRClient().isConnected();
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
      this.publish(content);
    } catch (e) {
      console.error('[RemoteClipboardMonitor] Failed to convert SignalR event:', e);
    }
  };

  private _startPolling(interval?: number): void {
    if (this.pollingTag) return;
    try {
      const pollingInterval = interval ?? 3000;
      logStartupPoint('remote.pollingScheduled', { intervalMs: pollingInterval });
      this.pollingTag = setTimer(
        () => {
          this.fetchLatest().catch(() => {});
        },
        pollingInterval,
        'remote_sync_poll'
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
      await this.fetchLatest();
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
  async fetchLatest(signal?: AbortSignal): Promise<ClipboardContent> {
    return (await this.fetchLatestSnapshot(signal)).content;
  }

  /** 一起返回读取的内容和取消信号，调用者可在后续 await 后检查它是否已过期。 */
  async fetchLatestSnapshot(signal?: AbortSignal): Promise<RemoteClipboardSnapshot> {
    return this._fetchOp.execute(true, undefined, signal ?? null, async (sig) => {
      const apiClient = await measureStartup('remote.getClient', () => getAPIClient());
      const read = async () => {
        if (sig.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
        const profile = await measureStartup('remote.getClipboard', () =>
          apiClient.getClipboard(sig)
        );
        if (sig.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
        if (!profile) throw new Error('No clipboard data returned');
        return profileDtoToContent(profile);
      };
      let content: ClipboardContent;
      let retried = false;
      // 推送与 GET 没有共同版本号；二者冲突时，用下一次读取消除先后次序的歧义。
      while (true) {
        const beforeFetch = this.currentContent;
        content = await read();
        if (sig.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
        const latest = this.currentContent;
        if (!latest || latest === beforeFetch || matchesLatestRemote(latest, content)) break;
        if (retried)
          throw Object.assign(new Error('Remote clipboard changed during both reads'), {
            name: 'AbortError',
          });
        retried = true;
      }
      logStartupPoint('remote.firstContent', { type: content.type, hasData: content.hasData });
      const snapshot = this.publish(content);
      clipboardSyncState.clearSyncError();
      return snapshot;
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

  private async _connectSignalR(server: ServerConfig, version: number): Promise<void> {
    if (this._signalRConnected) return;
    try {
      await measureStartup('remote.connectSignalR', async () => {
        const client = getSignalRClient();
        const onProfile = (event: ProfileChangedEvent) => {
          if (version === this.connectionVersion) this._signalREventCallback(event);
        };
        const onState = (state: ConnectionState) => {
          if (version === this.connectionVersion) this._signalRStateCallback(state);
        };
        this.unsubscribeSignalR?.();
        client.onRemoteClipboardChanged(onProfile);
        client.onConnectionStateChanged(onState);
        this.unsubscribeSignalR = () => {
          client.offRemoteClipboardChanged(onProfile);
          client.offConnectionStateChanged(onState);
        };
        await client.connect(server);
      });
      if (version !== this.connectionVersion) return;
      this._signalRConnected = true;
      console.log('[RemoteClipboardMonitor] SignalR connected');
    } catch (e) {
      if (version !== this.connectionVersion) return;
      console.error('[RemoteClipboardMonitor] Failed to connect SignalR:', e);
      clipboardSyncState.setSyncError({ title: '服务器连接断开' });
    }
  }

  private async _disconnectSignalR(): Promise<void> {
    this._signalRConnected = false;
    if (!this.unsubscribeSignalR) return;
    try {
      const client = getSignalRClient();
      this.unsubscribeSignalR();
      this.unsubscribeSignalR = null;
      await client.disconnect();
      console.log('[RemoteClipboardMonitor] SignalR disconnected');
    } catch {}
  }
}

export const remoteClipboardMonitor = RemoteClipboardMonitor.getInstance();
