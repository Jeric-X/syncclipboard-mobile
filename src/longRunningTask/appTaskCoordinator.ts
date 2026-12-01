/**
 * 前台界面与 Headless JS 共用的后台任务管理器。
 * 启停、配置变化和 AppState 切换统一串行处理；未启动时不响应配置通知。
 */

import { configService } from '../services/ConfigService';
import { backgroundRuntimeState } from '../services/BackgroundRuntimeState';
import { AppState } from 'react-native';
import { LongRunningTaskCoordinator } from './LongRunningTaskCoordinator';

class LongRunningTaskManager extends LongRunningTaskCoordinator {
  constructor() {
    let foreground = AppState.currentState === 'active';
    super(
      async () => ({
        backgroundEnabled:
          !backgroundRuntimeState.isTempDisabled() &&
          (await configService.getConfig()).enableBackgroundTasks,
        foreground,
      }),
      (name, error) => console.error(`[LongRunningTaskManager] Task "${name}" failed:`, error)
    );
    configService.subscribe(() => this.requestRefresh(true));
    backgroundRuntimeState.subscribe(() => this.requestRefresh(true));
    AppState.addEventListener('change', (state) => {
      // iOS 的授权弹窗也会进入 inactive；只有真正退后台才结束本次前台会话。
      if (state === 'inactive') return;
      const active = state === 'active';
      if (foreground === active) return;
      foreground = active;
      if (!active) this.noteBackgroundTransition();
      this.requestRefresh();
    });
  }

  private requestRefresh(configChanged = false): void {
    this.refresh(configChanged).catch((error) => {
      console.error('[LongRunningTaskManager] Failed to reconcile tasks:', error);
    });
  }
}

let manager: LongRunningTaskManager | undefined;

/** 取得同一协调器，传输队列可重试已启动的任务，无需导入具体任务。 */
export function getAppTaskCoordinator(): LongRunningTaskCoordinator {
  return (manager ??= new LongRunningTaskManager());
}

/** 运行时由入口安装一次；需要后台任务的操作可以请求同一个会话。 */
export const appRuntimeStartup = {
  request: undefined as (() => Promise<void>) | undefined,
};
