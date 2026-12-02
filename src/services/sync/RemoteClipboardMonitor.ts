/**
 * Remote Clipboard Monitor
 * 远程剪贴板变化监听服务 - 管理 SignalR 或定时轮询两种模式，
 * 通过发布订阅将变化事件通知给上层（ClipboardSyncService）。
 */

import type { ClipboardContent } from '../../types/clipboard';
import type { ClipboardContentType, ProfileDto } from '../../types/api';
import type { ProfileChangedEvent, ConnectionState } from 'signalr-client';
import { getSignalRClient } from 'signalr-client';
import { setTimer, clearTimer } from 'native-timer';
type ReadProfile = (signal: AbortSignal) => Promise<ProfileDto>;
import { profileDtoToContent } from '../../utils/clipboard/convert';
import { clipboardSyncState } from './SyncState';

import { DedupedOperation } from '../../utils/DedupedOperation';
import { logStartupPoint, measureStartup } from '../StartupTiming';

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
  private connectionRead?: ReadProfile;
  private lastRead?: ReadProfile;
  private _lastContentHash: string | null = null;
  /** 对 fetchLatest 进行去重：并发调用共享同一次请求；配置变更时通过 abort() 取消 */
  private readonly fetches = new WeakMap<ReadProfile, DedupedOperation<true, ClipboardContent>>();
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

  private notifyCallbacks(content: ClipboardContent, read: ReadProfile): void {
    const hash = content.profileHash || content.text;
    if (this.lastRead === read && hash === this._lastContentHash) return;
    this.lastRead = read;
    this._lastContentHash = hash;
    this.callbacks.forEach((cb) => cb(content));
  }

  /**
   * 建立远程监听（SignalR 或轮询）。
   * 并发入口复用连接和首次拉取；调用方可在后台执行，不作为运行时就绪条件。
   */
  connect(options: {
    read: ReadProfile;
    connectSignalR?: () => Promise<void>;
    interval?: number;
    signal: AbortSignal;
    refresh: () => Promise<void>;
  }): Promise<void> {
    if (this.connecting) return this.connecting;
    this.connectionRead = options.read;
    const version = this.connectionVersion;
    const operation = (async () => {
      if (options.signal.aborted) return;
      if (options.connectSignalR) {
        await this._connectSignalR(
          options.connectSignalR,
          version,
          options.signal,
          options.read,
          options.refresh
        );
      } else {
        this._startPolling(options.refresh, options.interval);
      }
      if (version === this.connectionVersion && !options.signal.aborted) await options.refresh();
    })().finally(() => {
      if (this.connecting === operation) this.connecting = null;
    });
    this.connecting = operation;
    return operation;
  }

  async disconnect(): Promise<void> {
    this.connectionVersion++;
    this.connecting = null;
    const read = this.connectionRead;
    this.connectionRead = undefined;
    if (read) {
      this.fetches.get(read)?.abort();
      this.fetches.delete(read);
      if (read === this.lastRead) this.lastRead = undefined;
    }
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

  private readonly _signalRStateCallback = (
    state: ConnectionState,
    refresh: () => Promise<void>
  ): void => {
    if (state === 'DISCONNECTED') {
      clipboardSyncState.setSyncError({ title: '服务器连接断开' });
    } else if (state === 'CONNECTED') {
      clipboardSyncState.clearSyncError();
      refresh().catch((e) => {
        console.error('[RemoteClipboardMonitor] Post-reconnect refresh failed:', e);
      });
    }
  };

  private readonly _signalREventCallback = (
    event: ProfileChangedEvent,
    read: ReadProfile
  ): void => {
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
      this.notifyCallbacks(content, read);
    } catch (e) {
      console.error('[RemoteClipboardMonitor] Failed to convert SignalR event:', e);
    }
  };

  private _startPolling(refresh: () => Promise<void>, interval?: number): void {
    if (this.pollingTag) return;
    try {
      const pollingInterval = interval ?? 3000;
      logStartupPoint('remote.pollingScheduled', { intervalMs: pollingInterval });
      this.pollingTag = setTimer(
        () => {
          refresh().catch(() => {});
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
   * 主动拉取最新远程剪贴板内容并返回。
   * 仅在内容哈希变化时触发回调（与 refresh 行为一致），但无论是否变化都返回内容。
   * @param signal 可选的取消信号
   * @returns 最新的远程剪贴板内容
   * @throws 无服务器连接或拉取失败时抛出异常
   */
  async fetchLatest(read: ReadProfile, signal: AbortSignal): Promise<ClipboardContent> {
    let fetch = this.fetches.get(read);
    if (!fetch) {
      fetch = new DedupedOperation(() => true);
      this.fetches.set(read, fetch);
    }
    return fetch.execute(true, undefined, signal, async (sig) => {
      if (sig.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
      const profile = await measureStartup('remote.getClipboard', () => read(sig));
      if (sig.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
      if (!profile) throw new Error('No clipboard data returned');
      const content: ClipboardContent = profileDtoToContent(profile);
      logStartupPoint('remote.firstContent', { type: content.type, hasData: content.hasData });
      this.notifyCallbacks(content, read);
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

  private async _connectSignalR(
    connect: () => Promise<void>,
    version: number,
    signal: AbortSignal,
    read: ReadProfile,
    refresh: () => Promise<void>
  ): Promise<void> {
    if (this._signalRConnected) return;
    try {
      await measureStartup('remote.connectSignalR', async () => {
        const client = getSignalRClient();
        const onProfile = (event: ProfileChangedEvent) => {
          if (!signal.aborted && version === this.connectionVersion)
            this._signalREventCallback(event, read);
        };
        const onState = (state: ConnectionState) => {
          if (!signal.aborted && version === this.connectionVersion)
            this._signalRStateCallback(state, refresh);
        };
        this.unsubscribeSignalR?.();
        client.onRemoteClipboardChanged(onProfile);
        client.onConnectionStateChanged(onState);
        this.unsubscribeSignalR = () => {
          client.offRemoteClipboardChanged(onProfile);
          client.offConnectionStateChanged(onState);
        };
        await connect();
      });
      if (signal.aborted || version !== this.connectionVersion) return;
      this._signalRConnected = true;
      console.log('[RemoteClipboardMonitor] SignalR connected');
    } catch (e) {
      if (signal.aborted || version !== this.connectionVersion) return;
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
