/**
 * 与 React 组件无关的服务运行时入口。
 * Android Activity 只请求 Headless 会话，由 Headless 统一初始化任务。
 */

import { logErrorDetails } from '@/utils/logErrorDetails';
import { AppState, Platform } from 'react-native';
import { create } from 'zustand';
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
let iosStartup: Promise<void> | null = null;
let installed = false;
let initializingSessionId: string | null = null;
let readySessionId: string | null = null;

/** 仅在已打开的 UI 回前台且需要重建运行时时显示启动画面。 */
export const useForegroundRecovery = create<Promise<void> | null>(() => null);
let stopping: Promise<void> | null = null;

let requesting: Promise<void> | null = null;
let resuming: Promise<void> | null = null;

let foregroundStartup: Promise<void> | undefined;
// 深链可能先于 active 事件到达，交给同一次前台恢复请求处理。
const pendingForegroundEntries: ((startup: Promise<void>) => void)[] = [];

/**
 * UI 和后台业务共用的运行时请求入口。'ui' 等待本次前台启动，失败后仍可显示页面；
 * true 用于显式恢复后台策略，无参数请求保留当前策略并向调用方报告失败。
 */
export function requestServiceRuntime(entry: boolean | 'ui' = false): Promise<void> {
  function request(resume: boolean): Promise<void> {
    switch (Platform.OS) {
      case 'android':
        return requestAndroidRuntime(resume);
      case 'ios':
        return requestIosRuntime(resume);
      default:
        return prepareRuntimeRequest(resume, () => initializing).then(startServiceRuntime);
    }
  }

  if (entry !== 'ui') {
    return request(entry);
  }
  if (installed && AppState.currentState !== 'active') {
    return new Promise((resolve) => pendingForegroundEntries.push(resolve));
  }
  return foregroundStartup ?? observeForegroundStartup(request(false));
}

async function requestIosRuntime(foregroundEntry: boolean): Promise<void> {
  await prepareRuntimeRequest(foregroundEntry, () => initializing);
  iosStartup ??= startServiceRuntime().catch((error) => {
    iosStartup = null;
    throw error;
  });
  return iosStartup;
}

async function requestAndroidRuntime(foregroundEntry: boolean): Promise<void> {
  await prepareRuntimeRequest(foregroundEntry, () => {
    const sessionId = ForegroundService.getSessionId();
    return initializing && sessionId ? waitForHeadlessSession(sessionId) : initializing;
  });
  requesting ??= ForegroundService.startHeadlessRuntime()
    .then(waitForHeadlessSession)
    .finally(() => {
      requesting = null;
    });
  return requesting;
}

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

/** 等待上次停止结束；只有显式前台恢复才重新应用暂停策略。 */
async function prepareRuntimeRequest(
  foregroundEntry: boolean,
  waitForInitialization: () => Promise<void> | null
): Promise<void> {
  if (stopping) {
    await stopping.catch(() => {});
  }
  if (foregroundEntry && !resuming) {
    resuming = (async () => {
      await waitForInitialization();
      if (stopping) {
        await stopping.catch(() => {});
      }
      await configService.getConfig();
      await applyStopPolicy(true);
    })().finally(() => {
      resuming = null;
    });
  }
  await resuming;
}

/** 执行共享服务初始化。Android 由 Headless 会话调用，iOS 由运行时入口调用。 */
export function startServiceRuntime(): Promise<void> {
  initializingSessionId = ForegroundService.getSessionId();
  if (initializing) return initializing;
  initializing = (async () => {
    const entryUptimeMs = getStartupElapsedMs();
    try {
      initLogger();
    } catch (error) {
      console.error('[ServiceRuntime] Logger initialization failed:', logErrorDetails(error));
    }
    logStartupPoint('runtime.entry', {
      entryUptimeMs: Math.round(entryUptimeMs),
      loggerInitMs: Math.round(getStartupElapsedMs() - entryUptimeMs),
      appState: AppState.currentState,
      sessionId: initializingSessionId,
    });
    await measureStartup('runtime.loadConfig', () => configService.getConfig());
    await measureStartup('runtime.foundation', prepareAppFoundation);
    const stopReason = await applyStopPolicy(false);
    const config = await configService.getConfig();
    useSettingsStore.setState({ config, isLoaded: true });
    logStartupPoint('runtime.configApplied', { stopReason });
    await measureStartup('runtime.startTasks', () => longRunningTaskManager.startAll());
    readySessionId = initializingSessionId;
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

function observeForegroundStartup(request: Promise<void>): Promise<void> {
  const startup = request.catch((error) => {
    if (foregroundStartup === startup) {
      foregroundStartup = undefined;
    }
    console.error('[ServiceRuntime] Startup failed:', logErrorDetails(error));
  });
  return startup;
}

function isForegroundRuntimeReady(): boolean {
  if (stopping || initializing) {
    return false;
  }
  if (Platform.OS === 'android') {
    return readySessionId !== null && readySessionId === ForegroundService.getSessionId();
  }
  return Platform.OS !== 'ios' || iosStartup !== null;
}

/** 从 index 安装进程级前台入口；短信 Headless 加载 bundle 时不会误启同步。 */
export function installServiceRuntime(): void {
  if (installed) return;
  installed = true;
  let phase: 'initial' | 'foreground' | 'background' = 'initial';
  const onForeground = (): void => {
    if (AppState.currentState !== 'active') {
      if (AppState.currentState === 'background' && phase === 'foreground') {
        phase = 'background';
      }
      foregroundStartup = undefined;
      return;
    }
    const returningToForeground =
      phase === 'background' || useForegroundRecovery.getState() !== null;
    const needsRecovery = returningToForeground && !isForegroundRuntimeReady();
    phase = 'foreground';
    foregroundStartup = observeForegroundStartup(requestServiceRuntime(true));
    const startup = foregroundStartup;
    if (needsRecovery) {
      useForegroundRecovery.setState(startup, true);
      void startup.then(() => {
        if (useForegroundRecovery.getState() === startup) {
          useForegroundRecovery.setState(null, true);
        }
      });
    } else {
      useForegroundRecovery.setState(null, true);
    }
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
  iosStartup = null;
  readySessionId = null;
  await longRunningTaskManager.stopAll();
  await dismissOverlay();
}

/** 仅由 Headless 接收用户控制后调用；前台服务生命周期本身不能结束任务。 */
export function stopServiceRuntime(sessionId: string, reason: string): Promise<void> {
  if (ForegroundService.getSessionId() !== sessionId) return Promise.resolve();
  if (stopping) return stopping;
  readySessionId = null;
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
