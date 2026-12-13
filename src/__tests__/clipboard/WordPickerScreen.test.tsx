import React from 'react';
// @ts-expect-error react-test-renderer 未提供类型声明
import TestRenderer, { act } from 'react-test-renderer';
import { BackHandler } from 'react-native';
import { withTiming } from 'react-native-reanimated';
import { WordPickerScreen } from '@/screens/WordPickerScreen';

jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/services/clipboard/LocalClipboard', () => ({ localClipboard: {} }));
jest.mock('segmentit', () => ({
  Segment: class {},
  useDefault: () => ({ doSegment: (text: string) => [{ w: text }] }),
}));
jest.mock('react-native-worklets', () => ({ scheduleOnRN: (fn: () => void) => fn() }));
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: { View: 'PickerAnimatedView' },
  Easing: jest.requireActual('react-native').Easing,
  useSharedValue: (value: number) => jest.requireActual('react').useRef({ value }).current,
  useAnimatedStyle: (read: () => unknown) => read(),
  withTiming: jest.fn((value: number) => value),
}));

it('分词面板和遮罩沿用进退场时长，连续关闭仅在退场完成后通知一次', () => {
  const onComplete = jest.fn();
  const back = jest.spyOn(BackHandler, 'addEventListener').mockReturnValue({ remove: jest.fn() });
  let screen: ReturnType<typeof TestRenderer.create>;
  const timing = jest.mocked(withTiming);
  try {
    act(() => {
      screen = TestRenderer.create(<WordPickerScreen text="短文本" onComplete={onComplete} />);
    });
    expect(timing.mock.calls.map(([, config]) => config?.duration)).toEqual([300, 300]);
    timing.mockClear();
    act(() => {
      const handleBack = back.mock.lastCall![1];
      expect(handleBack()).toBe(true);
      expect(handleBack()).toBe(true);
    });
    expect(timing.mock.calls.map(([, config]) => config?.duration)).toEqual([250, 250]);
    const finish = timing.mock.calls.find(([, , callback]) => callback)?.[2];
    expect(finish).toBeDefined();
    finish!(false);
    expect(onComplete).not.toHaveBeenCalled();
    finish!(true);
    expect(onComplete).toHaveBeenCalledTimes(1);
  } finally {
    act(() => screen?.unmount());
    back.mockRestore();
  }
});
