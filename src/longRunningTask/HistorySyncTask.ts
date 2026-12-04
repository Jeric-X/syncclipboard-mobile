/**
 * HistorySyncTask
 * 运行时负责启动和停止历史服务。历史服务自行监听配置和客户端变更。
 */

import { LongRunningTask } from './LongRunningTask';
import {
  getHistorySyncService,
  resetHistorySyncService,
} from '../services/history/HistorySyncService';

class HistorySyncTask extends LongRunningTask {
  readonly name = 'historySync';

  private service?: ReturnType<typeof getHistorySyncService>;

  async start(): Promise<void> {
    if (this.isRunning()) {
      return;
    }
    this.service = getHistorySyncService();
    await this.service.ensureInitialized();
  }

  async stop(): Promise<void> {
    if (this.service) {
      this.service = undefined;
      await resetHistorySyncService();
    }
  }

  isRunning(): boolean {
    return this.service?.isRunning() ?? false;
  }
}

export const historySyncTask = new HistorySyncTask();
