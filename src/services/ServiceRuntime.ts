/**
 * 与 React 组件无关的服务运行时入口。
 * Android Activity 只请求 Headless 会话，由 Headless 统一初始化任务。
 */
import { AppState, Platform } from 'react-native';
import { headlessRuntimeInitialization } from './headless/headlessRuntimeInitialization';
import * as ForegroundService from 'foreground-service';
import { configService } from './ConfigService';
import { backgroundRuntimeState } from './BackgroundRuntimeState';
import { longRunningTaskManager } from '../longRunningTask/LongRunningTaskManager';
import { useSettingsStore } from '../stores/settingsStore';
import { initLogger } from '../utils/Logger';
import { dismissOverlay } from '../utils/clipboardProxy';
import { logStartupPoint, measureStartup, getStartupElapsedMs } from './StartupTiming';
import { prepareAppFoundation } from './AppFoundation';

let initializing: Promise<void> | null = null;
let iosRuntimeReady = false;
let installed = false;
let stopping: Promise<void> | null = null;

/** Android 只由 Headless 任务调用；其他平台保留直接初始化入口。 */
export function startServiceRuntime(): Promise<void> {
  if (Platform.OS === 'ios' && iosRuntimeReady) {
    return Promise.resolve();
  }
  if (initializing) return initializing;
  initializing = (async () => {
    const entryUptimeMs = getStartupElapsedMs();
    try {
      initLogger();
    } catch (error) {
      console.error('[ServiceRuntime] Logger initialization failed:', error);
    }
    logStartupPoint('runtime.entry', {
      entryUptimeMs: Math.round(entryUptimeMs),
      loggerInitMs: Math.round(getStartupElapsedMs() - entryUptimeMs),
      appState: AppState.currentState,
      sessionId: ForegroundService.getSessionId(),
    });
    await measureStartup('runtime.loadConfig', () => configService.getConfig());
    await measureStartup('runtime.foundation', prepareAppFoundation);
    const stopReason = await applyStopPolicy(false);
    const config = await configService.getConfig();
    useSettingsStore.setState({ config, isLoaded: true });
    logStartupPoint('runtime.configApplied', { stopReason });
    await measureStartup('runtime.startTasks', () => longRunningTaskManager.startAll());
    iosRuntimeReady = Platform.OS === 'ios';
    logStartupPoint('runtime.ready');
  })().finally(() => {
    initializing = null;
  });
  return initializing;
}

/** 前台恢复先处理停止偏好，不直接初始化或重复启动后台任务。 */
async function applyStopPolicy(foregroundEntry: boolean): Promise<string | null> {
  const stopReason = ForegroundService.getStopReason();
  if (stopReason === 'stop') {
    await configService.updateModule('background', { enableBackgroundTasks: false });
  }
  if (foregroundEntry && ForegroundService.getStopReason() === stopReason) {
    ForegroundService.clearStopReason();
  }
  if (ForegroundService.getStopReason()) {
    backgroundRuntimeState.setTempDisabled(true);
  } else if (foregroundEntry) {
    backgroundRuntimeState.setTempDisabled(false);
  }
  return stopReason;
}

let requesting: Promise<void> | null = null;
let resuming: Promise<void> | null = null;

/** 原生会话可以在 JS 初始化完成前结束，此时及时释放界面等待。 */
async function waitForHeadlessSession(sessionId: string | null): Promise<void> {
  const subscription = ForegroundService.addSessionStoppedListener((event) =>
    headlessRuntimeInitialization.end(event.sessionId)
  );
  try {
    if (!sessionId || ForegroundService.getSessionId() !== sessionId) {
      throw new Error('Headless runtime could not be started');
    }
    await headlessRuntimeInitialization.wait(sessionId);
  } finally {
    subscription?.remove();
  }
}

/** UI 请求会话并等待就绪；原生创建调用本身不等待 JS，避免相互等待。 */
export async function requestServiceRuntime(foregroundEntry = false): Promise<void> {
  // 用户回到主界面时，必须等上一轮 Headless 自行清理完成，才能恢复新会话。
  if (stopping) await stopping.catch(() => {});
  if (foregroundEntry) {
    if (!resuming) {
      resuming = (async () => {
        const sessionId = Platform.OS === 'android' ? ForegroundService.getSessionId() : null;
        if (initializing && sessionId) {
          await waitForHeadlessSession(sessionId);
        } else {
          await initializing;
        }
        if (stopping) await stopping.catch(() => {});
        await configService.getConfig();
        await applyStopPolicy(true);
      })().finally(() => {
        resuming = null;
      });
    }
  }
  // 快捷页等无参数请求也必须等待同一轮前台恢复，不能抢先读取旧的停止策略。
  if (resuming) await resuming;
  if (Platform.OS !== 'android') return startServiceRuntime();
  if (!requesting) {
    requesting = ForegroundService.startHeadlessRuntime()
      .then(waitForHeadlessSession)
      .finally(() => {
        requesting = null;
      });
  }
  await requesting;
}

let foregroundStartup: Promise<boolean> | undefined;
// 深链可能先于 active 事件到达，交给同一次前台恢复请求处理。
const pendingForegroundEntries: ((startup: Promise<boolean>) => void)[] = [];

function tryRequestServiceRuntime(foregroundEntry: boolean): Promise<boolean> {
  const startup = requestServiceRuntime(foregroundEntry).then(
    () => true,
    (error) => {
      if (foregroundStartup === startup) {
        foregroundStartup = undefined;
      }
      console.error('[ServiceRuntime] Startup failed:', error);
      return false;
    }
  );
  return startup;
}

/** 主界面与深链等待同一次前台启动；只有真正的前台事件才恢复暂停策略。 */
export function waitForForegroundRuntime(): Promise<boolean> {
  if (installed && AppState.currentState !== 'active') {
    return new Promise((resolve) => pendingForegroundEntries.push(resolve));
  }
  return foregroundStartup ?? tryRequestServiceRuntime(false);
}

/** 从 index 安装进程级前台入口；短信 Headless 加载 bundle 时不会误启同步。 */
export function installServiceRuntime(): void {
  if (installed) return;
  installed = true;
  const onForeground = (): void => {
    if (AppState.currentState !== 'active') {
      foregroundStartup = undefined;
      return;
    }
    foregroundStartup = tryRequestServiceRuntime(true);
    for (const resolve of pendingForegroundEntries) {
      resolve(foregroundStartup);
    }
    pendingForegroundEntries.length = 0;
  };
  AppState.addEventListener('change', onForeground);
  onForeground();
}

/** 无界面也无原生服务持有运行时后，释放所有 JS 监听、连接与悬浮窗。 */
export async function stopServiceRuntimeIfIdle(): Promise<void> {
  // 就绪等待结束不代表底层初始化已结束；失败也需清理可能已启动的任务。
  await initializing?.catch(() => {});
  if (ForegroundService.getSessionId()) {
    return;
  }
  foregroundStartup = undefined;
  if (AppState.currentState === 'active') {
    return;
  }
  iosRuntimeReady = false;
  await longRunningTaskManager.stopAll();
  await dismissOverlay();
}

/** 仅由 Headless 接收用户控制后调用；前台服务生命周期本身不能结束任务。 */
export function stopServiceRuntime(sessionId: string, reason: string): Promise<void> {
  if (ForegroundService.getSessionId() !== sessionId) return Promise.resolve();
  if (stopping) return stopping;
  foregroundStartup = undefined;
  // 立即取消前台服务的等待与重试，不排在任务管理器的初始化后面。
  backgroundRuntimeState.setTempDisabled(true);
  stopping = (async () => {
    await initializing?.catch(() => {});
    if (ForegroundService.getSessionId() !== sessionId) return;
    try {
      // 配置写入失败也必须停止；保留原生命令供下次进入时补偿。
      if (reason === 'stop' || ForegroundService.getStopReason() === 'stop') {
        await configService.updateModule('background', { enableBackgroundTasks: false });
      }
    } finally {
      try {
        await longRunningTaskManager.stopAll();
        // 清理期间可能又收到永久停止，不能被先到的临时停止吞掉。
        if (reason !== 'stop' && ForegroundService.getStopReason() === 'stop') {
          await configService.updateModule('background', { enableBackgroundTasks: false });
        }
      } finally {
        await ForegroundService.finishHeadlessRuntime(sessionId);
      }
    }
  })().finally(() => {
    stopping = null;
  });
  return stopping;
}
