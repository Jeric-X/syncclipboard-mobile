/**
 * 前台界面与 Headless JS 共用的后台任务管理器。
 * 启停、配置变化和 AppState 切换统一串行处理；未启动时不响应配置通知。
 */

import { configService } from '../services/ConfigService';
import { backgroundRuntimeState } from '../services/BackgroundRuntimeState';
import { networkAutoSwitchService } from '../services/NetworkAutoSwitchService';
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
      if (active) {
        networkAutoSwitchService.invalidateCurrentNetwork();
      } else {
        this.noteBackgroundTransition();
      }
      this.requestRefresh();
    });
  }

  private requestRefresh(configChanged = false): void {
    this.refresh(configChanged).catch((error) => {
      console.error('[LongRunningTaskManager] Failed to reconcile tasks:', error);
    });
  }
}

export const longRunningTaskManager = new LongRunningTaskManager();
