import * as ForegroundService from 'foreground-service';
import ServiceRuntimeHeadlessTask from '@/services/headless/ServiceRuntimeHeadlessTask';
import { acquireKeepAliveOverlay } from '@/services/overlay/OverlayManager';
import { applyStopPolicy, startServiceRuntime } from '@/services/ServiceRuntime';

jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));
jest.mock('foreground-service', () => ({
  getSessionId: jest.fn(),
  addStopListener: jest.fn(),
  addTempStopListener: jest.fn(),
  addSessionStoppedListener: jest.fn(),
  markSessionReady: jest.fn(),
  finishHeadlessRuntime: jest.fn(),
}));
jest.mock('@/services/statistics/HeadlessLifetimeTracking', () => ({
  startHeadlessLifetimeTracking: () => jest.fn(),
}));
jest.mock('@/services/overlay/OverlayManager', () => ({ acquireKeepAliveOverlay: jest.fn() }));
jest.mock('@/services/ServiceRuntime', () => ({
  startServiceRuntime: jest.fn(),
  applyStopPolicy: jest.fn(),
  stopServiceRuntimeIfIdle: jest.fn(),
}));
import {
  runHeadlessServiceRuntimeSession,
  type HeadlessServiceRuntimeSessionDependencies,
} from '@/services/headless/headlessServiceRuntimeSession';

function setup() {
  let active = 'session-1';
  let listener: (id: string) => void = () => {};
  const unsubscribe = jest.fn();
  const releaseOverlay = jest.fn(async () => {});
  const deps: HeadlessServiceRuntimeSessionDependencies = {
    subscribeStopped: jest.fn((callback) => {
      listener = callback;
      return unsubscribe;
    }),
    isActive: (id) => active === id,
    initialize: jest.fn(async () => {}),
    acquireKeepAliveOverlay: jest.fn(() => releaseOverlay),
    markReady: jest.fn(),
    finishSession: jest.fn(async (id) => {
      if (active === id) active = '';
    }),
    shutdownIfIdle: jest.fn(async () => {}),
  };
  return {
    deps,
    unsubscribe,
    releaseOverlay,
    stop: (id = 'session-1') => {
      if (active === id) active = '';
      listener(id);
    },
  };
}

describe('Headless sync session', () => {
  it('keeps the task alive after initialization until its own service stops', async () => {
    const { deps, stop, unsubscribe, releaseOverlay } = setup();
    let finished = false;
    const task = runHeadlessServiceRuntimeSession('session-1', deps).then(() => {
      finished = true;
    });
    await Promise.resolve();
    expect(deps.markReady).toHaveBeenCalledWith('session-1');
    stop('sms-task');
    await Promise.resolve();
    expect(finished).toBe(false);
    expect(releaseOverlay).not.toHaveBeenCalled();
    stop();
    await task;
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(releaseOverlay).toHaveBeenCalledTimes(1);
    expect(deps.shutdownIfIdle).toHaveBeenCalledTimes(1);
  });

  it('clears native ownership before checking whether failed initialization left an idle runtime', async () => {
    const { deps } = setup();
    deps.initialize = jest.fn(async () => {
      throw new Error('startup failed');
    });
    deps.shutdownIfIdle = jest.fn(async () => {
      expect(deps.isActive('session-1')).toBe(false);
    });
    await expect(runHeadlessServiceRuntimeSession('session-1', deps)).rejects.toThrow(
      'startup failed'
    );
    expect(deps.finishSession).toHaveBeenCalledWith('session-1');
    expect(deps.shutdownIfIdle).toHaveBeenCalledTimes(1);
  });

  it('does not lose a stop request during asynchronous initialization', async () => {
    const { deps, stop, releaseOverlay } = setup();
    let initialized!: () => void;
    deps.initialize = jest.fn(() => new Promise<void>((resolve) => (initialized = resolve)));
    const task = runHeadlessServiceRuntimeSession('session-1', deps);
    stop();
    initialized();
    await task;
    expect(deps.markReady).not.toHaveBeenCalled();
    expect(releaseOverlay).toHaveBeenCalledTimes(1);
    expect(deps.shutdownIfIdle).toHaveBeenCalledTimes(1);
  });

  it('ignores a stale task delivered after the service was destroyed', async () => {
    const { deps, stop } = setup();
    stop();
    await runHeadlessServiceRuntimeSession('session-1', deps);
    expect(deps.initialize).not.toHaveBeenCalled();
    expect(deps.acquireKeepAliveOverlay).not.toHaveBeenCalled();
  });

  it('releases listeners and runtime ownership if startup fails', async () => {
    const { deps, unsubscribe, releaseOverlay } = setup();
    deps.initialize = jest.fn(async () => {
      throw new Error('Cannot initialize');
    });
    await expect(runHeadlessServiceRuntimeSession('session-1', deps)).rejects.toThrow(
      'Cannot initialize'
    );
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(releaseOverlay).toHaveBeenCalledTimes(1);
    expect(deps.shutdownIfIdle).toHaveBeenCalledTimes(1);
  });
});

describe('Headless 通知操作', () => {
  it('初始化期间和就绪后的通知都只更新策略，原生会话结束才清理', async () => {
    jest.mocked(ForegroundService.getSessionId).mockReturnValue('session-1');
    jest.mocked(applyStopPolicy).mockResolvedValue(null);
    let initialized!: () => void;
    jest.mocked(startServiceRuntime).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          initialized = resolve;
        })
    );
    const task = ServiceRuntimeHeadlessTask({ sessionId: 'session-1' });
    await Promise.resolve();
    const stop = jest.mocked(ForegroundService.addStopListener).mock.calls[0][0];
    const pause = jest.mocked(ForegroundService.addTempStopListener).mock.calls[0][0];
    const end = jest.mocked(ForegroundService.addSessionStoppedListener).mock.calls[0][0];
    expect(applyStopPolicy).toHaveBeenCalledTimes(1);
    expect(jest.mocked(applyStopPolicy).mock.invocationCallOrder[0]).toBeLessThan(
      jest.mocked(acquireKeepAliveOverlay).mock.invocationCallOrder[0]
    );
    pause();
    expect(applyStopPolicy).toHaveBeenCalledTimes(2);
    initialized();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ForegroundService.markSessionReady).toHaveBeenCalledWith('session-1');
    stop();
    expect(applyStopPolicy).toHaveBeenCalledTimes(3);
    expect(ForegroundService.finishHeadlessRuntime).not.toHaveBeenCalled();
    jest.mocked(ForegroundService.getSessionId).mockReturnValue(null);
    stop();
    expect(applyStopPolicy).toHaveBeenCalledTimes(3);
    end({ sessionId: 'session-1' });
    await task;
    expect(ForegroundService.finishHeadlessRuntime).toHaveBeenCalledTimes(1);
  });
});
