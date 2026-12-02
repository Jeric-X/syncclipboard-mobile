import { LongRunningTask } from './LongRunningTask';
import { RemoteClipboardSync } from '../services/sync/RemoteClipboardSync';

/** 将运行时生命周期转交给剪贴板同步层。 */
export class RemoteClipboardMonitorTask extends LongRunningTask {
  readonly name = 'remoteClipboardMonitor';
  private started = false;
  private readonly sync = new RemoteClipboardSync();

  async start() {
    if (this.started) return;
    this.started = true;
    await this.sync.reconnect();
  }

  async stop() {
    this.started = false;
    await this.sync.stop();
  }

  isRunning() {
    return this.started;
  }

  override async onConfigChanged() {
    if (this.started) await this.sync.reconnect();
  }

  override async onBackground() {
    await this.sync.background();
  }

  override async onForeground() {
    if (this.started) await this.sync.reconnect(true);
  }
}

export const remoteClipboardMonitorTask = new RemoteClipboardMonitorTask();
