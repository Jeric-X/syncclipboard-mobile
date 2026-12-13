import { requireNativeModule } from 'expo-modules-core';
import { clearAllTimers, clearTimer, nativeSleep, setTimer } from 'native-timer';
import { Platform } from 'react-native';

jest.unmock('native-timer');
jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));
jest.mock('expo-modules-core', () => ({ requireNativeModule: jest.fn() }));

let nextId = 0;
let onTick: (event: { id: number }) => void;
const nativeModule = {
  scheduleOnce: jest.fn((_delay: number) => ++nextId),
  cancel: jest.fn(),
  addListener: jest.fn((_event, listener) => {
    onTick = listener;
    return { remove: jest.fn() };
  }),
};
jest.mocked(requireNativeModule).mockReturnValue(nativeModule);

afterEach(() => {
  clearAllTimers();
  jest.clearAllMocks();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test('sleep consumes one native message without scheduling or cancelling another', async () => {
  const controller = new AbortController();
  const waiting = nativeSleep(1000, controller.signal);
  const id = nextId;
  onTick({ id });
  await waiting;
  controller.abort();
  expect(nativeModule.scheduleOnce).toHaveBeenCalledWith(1000);
  expect(nativeModule.scheduleOnce).toHaveBeenCalledTimes(1);
  expect(nativeModule.cancel).not.toHaveBeenCalled();
});

test('abort wakes only its own sleep and ignores a late tick', async () => {
  const controller = new AbortController();
  const waiting = nativeSleep(1000, controller.signal);
  const id = nextId;
  const other = nativeSleep(1, new AbortController().signal);
  controller.abort();
  await waiting;
  onTick({ id });
  expect(nativeModule.cancel).toHaveBeenCalledTimes(1);
  expect(nativeModule.cancel).toHaveBeenCalledWith(id);
  onTick({ id: nextId });
  await other;
});

test('an already cancelled wait does not allocate a message', async () => {
  const controller = new AbortController();
  controller.abort();
  await nativeSleep(1000, controller.signal);
  expect(nativeModule.scheduleOnce).not.toHaveBeenCalled();
});

test('a timer can stop itself and a queued tick cannot restart it', () => {
  const callback = jest.fn(() => clearTimer('poll'));
  setTimer(callback, 20, 'poll');
  onTick({ id: nextId });
  const count = nativeModule.scheduleOnce.mock.calls.length;
  onTick({ id: nextId });
  expect(callback).toHaveBeenCalledTimes(1);
  expect(nativeModule.scheduleOnce).toHaveBeenCalledTimes(count);
});

test('late ticks cannot fire a replacement timer or duplicate a repeat', () => {
  const stale = jest.fn();
  const current = jest.fn();
  setTimer(stale, 10, 'poll');
  const oldId = nextId;
  setTimer(current, 20, 'poll');
  expect(nativeModule.cancel).toHaveBeenCalledWith(oldId);
  const firstId = nextId;
  onTick({ id: oldId });
  expect(stale).not.toHaveBeenCalled();
  expect(current).not.toHaveBeenCalled();
  onTick({ id: firstId });
  onTick({ id: firstId });
  expect(current).toHaveBeenCalledTimes(1);
  onTick({ id: nextId });
  expect(current).toHaveBeenCalledTimes(2);
  expect(nativeModule.scheduleOnce).toHaveBeenLastCalledWith(20);
});

test.each(['ios', 'android'] as const)(
  '%s schedules both repeats and independent sleeps natively and clears only repeats',
  async (os) => {
    jest.replaceProperty(Platform, 'OS', os);
    const waiting = nativeSleep(15, new AbortController().signal);
    const sleepId = nextId;
    const callback = jest.fn();
    setTimer(callback, 10);
    const timerId = nextId;
    expect(nativeModule.scheduleOnce.mock.calls).toEqual([[15], [10]]);

    clearAllTimers();
    expect(nativeModule.cancel.mock.calls).toEqual([[timerId]]);
    onTick({ id: timerId });
    expect(callback).not.toHaveBeenCalled();
    onTick({ id: sleepId });
    await waiting;
  }
);

test('web keeps JS delays for both sleep and repeat', async () => {
  jest.replaceProperty(Platform, 'OS', 'web');
  jest.useFakeTimers();
  const callback = jest.fn();
  setTimer(callback, 10);
  const waiting = nativeSleep(15, new AbortController().signal);
  jest.advanceTimersByTime(10);
  clearAllTimers();
  jest.advanceTimersByTime(10);
  await waiting;
  expect(callback).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
  expect(nativeModule.scheduleOnce).not.toHaveBeenCalled();
});
