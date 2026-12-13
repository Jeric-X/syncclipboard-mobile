import { Platform } from 'react-native';
import { requireNativeModule } from 'expo-modules-core';

export type TimerCallback = () => void;
type Cancel = () => void;

interface NativeTimerModuleInterface {
  scheduleOnce(delayMs: number): number;
  cancel(id: number): void;
  addListener(eventName: 'onTick', listener: (event: { id: number }) => void): void;
}

let nativeModule: NativeTimerModuleInterface | undefined;
const pending = new Map<number, TimerCallback>();
const timers = new Map<string, Cancel>();
let tagCounter = 0;

function getNativeModule(): NativeTimerModuleInterface {
  if (!nativeModule) {
    const module = requireNativeModule<NativeTimerModuleInterface>('NativeTimerModule');
    module.addListener('onTick', ({ id }) => {
      // 按单次调度的 ID 消费事件，已取消或同名重启前的旧消息直接丢弃。
      const callback = pending.get(id);
      pending.delete(id);
      callback?.();
    });
    nativeModule = module;
  }
  return nativeModule;
}

/** 单次可取消的延迟调度。重复调度由 JS 统一管理。 */
function scheduleOnce(callback: TimerCallback, delayMs: number): Cancel {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') {
    const timeout = globalThis.setTimeout(callback, delayMs);
    return () => globalThis.clearTimeout(timeout);
  }

  const module = getNativeModule();
  const id = module.scheduleOnce(delayMs);
  pending.set(id, callback);
  return () => {
    pending.delete(id);
    module.cancel(id);
  };
}

/** 启动重复计时器，替换同名计时器，返回可用于停止的标签。 */
export function setTimer(callback: TimerCallback, intervalMs: number, tag?: string): string {
  const timerTag = tag ?? `timer_${++tagCounter}`;
  clearTimer(timerTag);

  const tick = () => {
    // 先登记下一次，回调内部可以直接停止或替换自己。
    timers.set(timerTag, scheduleOnce(tick, intervalMs));
    try {
      callback();
    } catch (error) {
      console.error(`[NativeTimer] Error in callback for tag "${timerTag}":`, error);
    }
  };
  timers.set(timerTag, scheduleOnce(tick, intervalMs));
  return timerTag;
}

/** 停止指定计时器。 */
export function clearTimer(tag: string): void {
  const cancel = timers.get(tag);
  timers.delete(tag);
  cancel?.();
}

/** 停止全部重复计时器，独立的等待由各自的 AbortSignal 取消。 */
export function clearAllTimers(): void {
  for (const cancel of timers.values()) {
    cancel();
  }
  timers.clear();
}

/** 等待一次，取消时立即唤醒等待方。 */
export function nativeSleep(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const cancel = scheduleOnce(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    function onAbort() {
      cancel();
      resolve();
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
