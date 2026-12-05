/**
 * BackgroundRuntimeState
 * 运行时（非持久化）后台任务状态，与 Zustand settingsStore 解耦。
 *
 * 将 isTempDisabledBackgroundTasks 从 settingsStore 中剥离到此独立模块，
 * 使 BackgroundServiceManager 不再反向依赖 UI 状态层（Zustand store）。
 *
 * settingsStore 在模块加载时订阅此单例，将变化镜像到 isTempDisabledBackgroundTasks，
 * 以驱动 UI 响应；BackgroundServiceManager 直接写入并订阅此模块，无需感知 store。
 */

type Listener = () => void;

class BackgroundRuntimeStateClass {
  private _isTempDisabled = false;
  private _listeners = new Set<Listener>();

  /** 当前是否被临时禁用 */
  isTempDisabled(): boolean {
    return this._isTempDisabled;
  }

  /**
   * 设置临时禁用状态，并通知所有订阅者。
   * 由 BackgroundServiceManager 中 ForegroundService.addTempStopListener 直接调用；
   * settingsStore 订阅此通知并将变化镜像到 isTempDisabledBackgroundTasks UI 状态。
   */
  setTempDisabled(value: boolean): void {
    if (this._isTempDisabled === value) return;
    this._isTempDisabled = value;
    this._notify();
  }

  /**
   * 订阅状态变化，返回取消订阅函数。
   * BackgroundServiceManager 通过此接口感知临时禁用状态变化，无需依赖 store。
   */
  subscribe(listener: Listener): () => void {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  private _notify(): void {
    this._listeners.forEach((l) => {
      try {
        l();
      } catch (e) {
        console.error('[BackgroundRuntimeState] Listener error:', e);
      }
    });
  }
}

export const backgroundRuntimeState = new BackgroundRuntimeStateClass();

// UI 请求和 Headless 初始化可能重叠；这里只观察它们何时结束，不启动服务。
const pendingStartups = new Set<Promise<void>>();

export function trackRuntimeStartup(startup: Promise<void>): Promise<void> {
  pendingStartups.add(startup);
  const finished = () => pendingStartups.delete(startup);
  void startup.then(finished, finished);
  return startup;
}

export function getPendingRuntimeStartup(): Promise<void> | undefined {
  return pendingStartups.values().next().value;
}

/** 设置界面更新临时暂停状态时使用的原生与内存依赖。 */
export interface BackgroundTaskPauseDependencies {
  getStopReason: () => string | null;
  clearStopReason: () => void;
  setTempDisabled: (disabled: boolean) => void;
}

/** 更新用户显式选择的临时暂停状态。 */
export function updateBackgroundTaskPause(
  disabled: boolean,
  deps: BackgroundTaskPauseDependencies
): void {
  // 先解除原生暂停，再让订阅者重新评估前台服务；永久停止由配置处理。
  if (!disabled && deps.getStopReason() === 'temporary') {
    deps.clearStopReason();
  }
  deps.setTempDisabled(disabled);
}
