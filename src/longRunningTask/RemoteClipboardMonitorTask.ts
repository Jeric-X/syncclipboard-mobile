/**
 * RemoteClipboardMonitorTask
 * 持续任务：管理远程剪贴板监听（RemoteClipboardMonitor）的连接生命周期。
 *
 * 职责：
 * - 连接/断开 remoteClipboardMonitor（SignalR 或轮询）
 * - Factory 切服时立即使旧监听失效，任务管理器随后按配置恢复监听
 * - onBackground / onForeground 控制后台断开与前台恢复
 *
 * 注册为 keepAlive = true，后台是否断开连接由 onBackground 内部逻辑决定。
 * 生命周期由 LongRunningTaskManager 统一管理。
 */

import { logErrorDetails } from '@/utils/logErrorDetails';
import { LongRunningTask } from './LongRunningTask';
import { subscribeActiveClientChange } from '../services/ClientFactory';
import { remoteClipboardMonitor } from '../services/sync/RemoteClipboardMonitor';
import { configService } from '../services/ConfigService';
import { clipboardSyncState } from '../services/sync/SyncState';

export class RemoteClipboardMonitorTask extends LongRunningTask {
  readonly name = 'remoteClipboardMonitor';

  private _started = false;
  private lifecycle = 0;
  private unsubscribeClient: (() => void) | null = null;
  private _activePollingInterval: number | undefined = undefined;

  async start(): Promise<void> {
    if (this._started) return;
    // 任务生命周期与当前是否有服务器分离，以便无服务器时仍能接收配置变化。
    this._started = true;
    this.unsubscribeClient = subscribeActiveClientChange(() => {
      this.lifecycle++;
      remoteClipboardMonitor.detachClient();
    });
    await this.onConfigChanged();
  }

  async stop(): Promise<void> {
    this.lifecycle++;
    this._started = false;
    this.unsubscribeClient?.();
    this.unsubscribeClient = null;
    this._activePollingInterval = undefined;
    await remoteClipboardMonitor.disconnect();
  }

  isRunning(): boolean {
    return this._started;
  }

  override async onConfigChanged(): Promise<void> {
    if (!this._started) return;
    const lifecycle = this.lifecycle;
    const server = await configService.getActiveServer();
    const config = await configService.getConfig();
    if (lifecycle !== this.lifecycle) return;
    const newPollingInterval = config?.remotePollingInterval;

    const pollingIntervalChanged = newPollingInterval !== this._activePollingInterval;

    this._activePollingInterval = newPollingInterval;
    if (!server) {
      clipboardSyncState.setRemoteContent(null);
      await remoteClipboardMonitor.disconnect();
      return;
    }

    if (pollingIntervalChanged && remoteClipboardMonitor.isPolling()) {
      await remoteClipboardMonitor.disconnect();
      if (lifecycle !== this.lifecycle) {
        return;
      }
    }
    if (!remoteClipboardMonitor.isConnected()) {
      this.runInBackground(() => remoteClipboardMonitor.connect());
    }
  }

  override async onBackground(): Promise<void> {
    await remoteClipboardMonitor.handleBackground();
  }

  override async onForeground(): Promise<void> {
    if (this._started) this.runInBackground(() => remoteClipboardMonitor.handleForeground());
  }

  private runInBackground(operation: () => Promise<void>): void {
    void operation().catch((error) => {
      console.error(
        '[RemoteClipboardMonitorTask] Remote operation failed:',
        logErrorDetails(error)
      );
      clipboardSyncState.setSyncError({ title: '服务器连接断开' });
    });
  }
}

export const remoteClipboardMonitorTask = new RemoteClipboardMonitorTask();
