import { headlessRuntimeInitialization } from './headlessRuntimeInitialization';
import { acquireKeepAliveOverlay } from '../overlay/OverlayManager';
import { backgroundRuntimeState } from '../BackgroundRuntimeState';
import { Platform } from 'react-native';
import * as ForegroundService from 'foreground-service';
import { startServiceRuntime, applyStopPolicy, stopServiceRuntimeIfIdle } from '../ServiceRuntime';
import { startHeadlessLifetimeTracking } from '../statistics/HeadlessLifetimeTracking';
import { runHeadlessServiceRuntimeSession } from './headlessServiceRuntimeSession';

/** 暂停时释放本会话的保活悬浮窗，前台恢复后再按设置获取。 */
function acquireSessionOverlay(): () => Promise<void> {
  let release: (() => Promise<void>) | undefined;
  const update = (): void => {
    if (backgroundRuntimeState.isTempDisabled()) {
      void release?.();
      release = undefined;
    } else {
      release ??= acquireKeepAliveOverlay();
    }
  };
  const unsubscribe = backgroundRuntimeState.subscribe(update);
  update();
  return async () => {
    unsubscribe();
    await release?.();
  };
}

/** 无 Activity 的服务运行时入口；Promise 直到进程级会话结束才结束。 */
export default async function ServiceRuntimeHeadlessTask(data: {
  sessionId: string;
}): Promise<void> {
  if (Platform.OS !== 'android' || ForegroundService.getSessionId() !== data.sessionId) return;
  const stopTracking = startHeadlessLifetimeTracking();
  console.info('[ServiceRuntimeHeadlessTask] Starting session', data.sessionId);
  const handleControl = (): void => {
    if (ForegroundService.getSessionId() === data.sessionId) {
      void applyStopPolicy().catch((error) => {
        console.error('[ServiceRuntimeHeadlessTask] Failed to apply notification action:', error);
      });
    }
  };
  const stop = ForegroundService.addStopListener(handleControl);
  const temporary = ForegroundService.addTempStopListener(handleControl);
  try {
    // 原生命令可能早于 JS 订阅；先应用暂停状态，再获取悬浮窗和启动任务。
    handleControl();
    await runHeadlessServiceRuntimeSession(data.sessionId, {
      subscribeStopped: (listener) => {
        const subscription = ForegroundService.addSessionStoppedListener(({ sessionId }) =>
          listener(sessionId)
        );
        return () => subscription?.remove();
      },
      isActive: (sessionId) => ForegroundService.getSessionId() === sessionId,
      initialize: () =>
        headlessRuntimeInitialization.initialize(data.sessionId, startServiceRuntime),
      acquireKeepAliveOverlay: acquireSessionOverlay,
      markReady: ForegroundService.markSessionReady,
      finishSession: ForegroundService.finishHeadlessRuntime,
      shutdownIfIdle: stopServiceRuntimeIfIdle,
    });
  } finally {
    stop?.remove();
    temporary?.remove();
    headlessRuntimeInitialization.end(data.sessionId);
    await stopTracking();
  }
  console.info('[ServiceRuntimeHeadlessTask] Session stopped', data.sessionId);
}
