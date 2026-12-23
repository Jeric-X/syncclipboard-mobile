/**
 * SignalR Client Module
 *
 * 统一的 SignalR 客户端接口，对外不体现平台差异：
 * - Android / iOS: 使用各自的原生 SignalR 客户端
 * - 其他平台: 使用 JS @microsoft/signalr 库
 */

import { Platform } from 'react-native';
import { requireNativeModule, type SharedObject } from 'expo-modules-core';
import * as SignalR from '@microsoft/signalr';
import { buildBasicAuthHeader } from './basicAuth';

// ========== Types (self-contained, no cross-module imports) ==========

export interface ServerConfig {
  type: 'syncclipboard' | 'webdav' | 's3';
  url: string;
  username?: string;
  password?: string;
}

interface ProfileDto {
  type: string;
  hash?: string;
  text: string;
  hasData: boolean;
  dataName?: string;
  transferDataHash?: string;
  size?: number;
}

// ========== Shared Types ==========

export interface ProfileChangedEvent {
  type: string;
  hash: string;
  text: string;
  hasData: boolean;
  dataName?: string;
  transferDataHash?: string;
  size: number;
}

export interface HistoryChangedEvent {
  hash: string;
  text: string;
  type: string;
  hasData: boolean;
  size: number;
  title?: string | null;
  tags?: string[] | null;
  starred: boolean;
  pinned: boolean;
  version: number;
  isDeleted: boolean;
  createTime?: string;
  lastModified?: string;
  lastAccessed?: string;
}

export type ConnectionState = 'CONNECTED' | 'DISCONNECTED' | 'CONNECTING' | 'RECONNECTING';

export interface RemoteClipboardChangedCallback {
  (event: ProfileChangedEvent): void;
}

export interface RemoteHistoryChangedCallback {
  (event: HistoryChangedEvent): void;
}

// ========== Native Module Types ==========

type NativeStateChangedEvent = { state: ConnectionState };

type NativeEventPayloads = {
  onProfileChanged: ProfileChangedEvent;
  onHistoryChanged: HistoryChangedEvent;
  onStateChanged: NativeStateChangedEvent;
};

type NativeEvents = {
  [K in keyof NativeEventPayloads]: (event: NativeEventPayloads[K]) => void;
};

interface NativeConnection extends InstanceType<SharedObject<NativeEvents>> {
  connect(): void;
  getState(): ConnectionState;
}

interface NativeSignalRModule {
  Connection: new (url: string, username: string, password: string) => NativeConnection;
}

// Expo 用发出事件的 SharedObject 作为 this。原生持有的函数不应强引用该对象。
const nativeHandlers = new WeakMap<NativeConnection, NativeEvents>();

function forwardNativeEvent<K extends keyof NativeEvents>(name: K) {
  return function (this: NativeConnection, event: NativeEventPayloads[K]) {
    nativeHandlers.get(this)?.[name](event);
  };
}

// ========== Unified SignalR Client ==========

class NativeSignalRClient {
  private current: {
    connection: NativeConnection;
    url: string;
    username: string;
    password: string;
  } | null = null;
  private profileCallbacks = new Set<RemoteClipboardChangedCallback>();
  private historyCallbacks = new Set<RemoteHistoryChangedCallback>();
  private stateCallbacks = new Set<(state: ConnectionState) => void>();

  constructor(private readonly nativeModule: NativeSignalRModule) {}

  async connect(serverConfig: ServerConfig): Promise<void> {
    if (serverConfig.type !== 'syncclipboard') {
      throw new Error('SignalR is only supported for SyncClipboard server type');
    }

    const { url } = serverConfig;
    const username = serverConfig.username ?? '';
    const password = serverConfig.password ?? '';
    const current = this.current;
    const sameAccount =
      current?.url === url && current.username === username && current.password === password;
    if (sameAccount) {
      current.connection.connect();
      return;
    }

    this.releaseConnection();
    const connection = new this.nativeModule.Connection(url, username, password);
    this.current = { connection, url, username, password };
    try {
      nativeHandlers.set(connection, {
        onProfileChanged: (event) => this.dispatch(connection, this.profileCallbacks, event),
        onHistoryChanged: (event) => this.dispatch(connection, this.historyCallbacks, event),
        onStateChanged: ({ state }) => this.dispatch(connection, this.stateCallbacks, state),
      });
      connection.addListener('onProfileChanged', forwardNativeEvent('onProfileChanged'));
      connection.addListener('onHistoryChanged', forwardNativeEvent('onHistoryChanged'));
      connection.addListener('onStateChanged', forwardNativeEvent('onStateChanged'));
      connection.connect();
    } catch (error) {
      this.releaseConnection();
      throw error;
    }
  }

  private dispatch<T>(
    source: NativeConnection,
    callbacks: Set<(value: T) => void>,
    value: T
  ): void {
    for (const callback of callbacks) {
      if (source !== this.current?.connection) {
        return;
      }
      try {
        callback(value);
      } catch (error) {
        console.error('[NativeSignalRClient] Error in event callback:', error);
      }
    }
  }

  private releaseConnection(): void {
    const connection = this.current?.connection;
    this.current = null;
    if (connection) {
      nativeHandlers.delete(connection);
      connection.release();
    }
  }

  async disconnect(): Promise<void> {
    this.releaseConnection();
  }

  isConnected(): boolean {
    return this.getConnectionState() === 'CONNECTED';
  }

  getConnectionState(): ConnectionState {
    return this.current?.connection.getState() ?? 'DISCONNECTED';
  }

  onRemoteClipboardChanged(callback: RemoteClipboardChangedCallback): void {
    this.profileCallbacks.add(callback);
  }

  offRemoteClipboardChanged(callback: RemoteClipboardChangedCallback): void {
    this.profileCallbacks.delete(callback);
  }

  onRemoteHistoryChanged(callback: RemoteHistoryChangedCallback): void {
    this.historyCallbacks.add(callback);
  }

  offRemoteHistoryChanged(callback: RemoteHistoryChangedCallback): void {
    this.historyCallbacks.delete(callback);
  }

  onConnectionStateChanged(callback: (state: ConnectionState) => void): void {
    this.stateCallbacks.add(callback);
  }

  offConnectionStateChanged(callback: (state: ConnectionState) => void): void {
    this.stateCallbacks.delete(callback);
  }

  clearCallbacks(): void {
    this.profileCallbacks.clear();
    this.historyCallbacks.clear();
    this.stateCallbacks.clear();
  }
}

class JSSignalRClient {
  private connection: SignalR.HubConnection | null = null;
  private serverConfig: ServerConfig | null = null;
  private profileCallbacks = new Set<RemoteClipboardChangedCallback>();
  private historyCallbacks = new Set<RemoteHistoryChangedCallback>();
  private stateCallbacks = new Set<(state: ConnectionState) => void>();
  private isConnecting = false;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 5;

  async connect(serverConfig: ServerConfig): Promise<void> {
    if (serverConfig.type !== 'syncclipboard') {
      throw new Error('SignalR is only supported for SyncClipboard server type');
    }

    if (this.isConnecting) {
      return;
    }

    if (this.connection && this.serverConfig?.url === serverConfig.url) {
      if (this.connection.state === SignalR.HubConnectionState.Connected) {
        return;
      }
    }

    await this.disconnect();
    this.serverConfig = serverConfig;
    this.isConnecting = true;

    try {
      const hubUrl = serverConfig.url.replace(/\/$/, '') + '/SyncClipboardHub';
      const headers: Record<string, string> = {};
      if (serverConfig.username && serverConfig.password) {
        headers.Authorization = buildBasicAuthHeader(serverConfig.username, serverConfig.password);
      }

      this.connection = new SignalR.HubConnectionBuilder()
        .withUrl(hubUrl, { headers, skipNegotiation: false })
        .withAutomaticReconnect({
          nextRetryDelayInMilliseconds: (retryContext) => {
            if (retryContext.previousRetryCount >= this.maxReconnectAttempts) return null;
            return Math.min(2000 * Math.pow(2, retryContext.previousRetryCount), 32000);
          },
        })
        .configureLogging(SignalR.LogLevel.Information)
        .build();

      this.connection.on('RemoteProfileChanged', (profile: ProfileDto) => {
        const event: ProfileChangedEvent = {
          type: profile.type,
          hash: profile.hash || '',
          text: profile.text,
          hasData: profile.hasData,
          dataName: profile.dataName,
          transferDataHash: profile.transferDataHash,
          size: profile.size || 0,
        };
        this.profileCallbacks.forEach((cb) => {
          try {
            cb(event);
          } catch (e) {
            console.error('[JSSignalRClient] Error in profile callback:', e);
          }
        });
      });

      this.connection.on('RemoteHistoryChanged', (record: HistoryChangedEvent) => {
        this.historyCallbacks.forEach((cb) => {
          try {
            cb(record);
          } catch (e) {
            console.error('[JSSignalRClient] Error in history callback:', e);
          }
        });
      });

      this.connection.onreconnecting(() => {
        this.reconnectAttempts++;
        this.stateCallbacks.forEach((cb) => cb('RECONNECTING'));
      });

      this.connection.onreconnected(() => {
        this.reconnectAttempts = 0;
        this.stateCallbacks.forEach((cb) => cb('CONNECTED'));
      });

      this.connection.onclose(() => {
        this.stateCallbacks.forEach((cb) => cb('DISCONNECTED'));
      });

      await this.connection.start();
      this.reconnectAttempts = 0;
      this.isConnecting = false;
    } catch (error) {
      this.isConnecting = false;
      throw error;
    }
  }

  async disconnect(): Promise<void> {
    if (this.connection) {
      try {
        await this.connection.stop();
      } catch (e) {
        console.error('[JSSignalRClient] Error during disconnect:', e);
      }
      this.connection = null;
    }
    this.serverConfig = null;
    this.isConnecting = false;
  }

  isConnected(): boolean {
    return this.connection?.state === SignalR.HubConnectionState.Connected;
  }

  getConnectionState(): ConnectionState {
    if (!this.connection) return 'DISCONNECTED';
    switch (this.connection.state) {
      case SignalR.HubConnectionState.Connected:
        return 'CONNECTED';
      case SignalR.HubConnectionState.Connecting:
        return 'CONNECTING';
      case SignalR.HubConnectionState.Reconnecting:
        return 'RECONNECTING';
      default:
        return 'DISCONNECTED';
    }
  }

  onRemoteClipboardChanged(callback: RemoteClipboardChangedCallback): void {
    this.profileCallbacks.add(callback);
  }

  offRemoteClipboardChanged(callback: RemoteClipboardChangedCallback): void {
    this.profileCallbacks.delete(callback);
  }

  onRemoteHistoryChanged(callback: RemoteHistoryChangedCallback): void {
    this.historyCallbacks.add(callback);
  }

  offRemoteHistoryChanged(callback: RemoteHistoryChangedCallback): void {
    this.historyCallbacks.delete(callback);
  }

  onConnectionStateChanged(callback: (state: ConnectionState) => void): void {
    this.stateCallbacks.add(callback);
  }

  offConnectionStateChanged(callback: (state: ConnectionState) => void): void {
    this.stateCallbacks.delete(callback);
  }

  clearCallbacks(): void {
    this.profileCallbacks.clear();
    this.historyCallbacks.clear();
    this.stateCallbacks.clear();
  }
}

// ========== Public Interface ==========

export type SignalRClient = NativeSignalRClient | JSSignalRClient;

let signalRClientInstance: SignalRClient | null = null;

/** 创建拥有独立连接、订阅与重连生命周期的客户端。 */
export function createSignalRClient(): SignalRClient {
  if (Platform.OS === 'android' || Platform.OS === 'ios') {
    const nativeModule = requireNativeModule<NativeSignalRModule>('SignalRClientModule');
    return new NativeSignalRClient(nativeModule);
  }
  return new JSSignalRClient();
}

export function getSignalRClient(): SignalRClient {
  signalRClientInstance ??= createSignalRClient();
  return signalRClientInstance;
}

export function resetSignalRClient(): void {
  if (signalRClientInstance) {
    signalRClientInstance.disconnect();
    signalRClientInstance = null;
  }
}
