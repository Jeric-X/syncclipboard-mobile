import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { BackHandler, Platform } from 'react-native';
import { exitCallback, timing } from '../helpers/bottomSheet';
import Animated from 'react-native-reanimated';
import { BottomSheetOverlay } from '@/components/BottomSheetOverlay';
import { WordPickerScreen } from '@/screens/WordPickerScreen';

jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/services/clipboard/LocalClipboard', () => ({ localClipboard: {} }));
jest.mock('segmentit', () => ({
  Segment: class {},
  useDefault: () => ({ doSegment: (text: string) => [{ w: text }] }),
}));
jest.mock('react-native-feather', () => ({ X: 'X' }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 34 }) }));

it.each(['android', 'ios'] as const)(
  '%s 分词面板和遮罩沿用进退场时长，连续关闭仅在退场完成后通知一次',
  async (os) => {
    const originalOS = Platform.OS;
    Platform.OS = os;
    timing.mockClear();
    const onComplete = jest.fn();
    const back = jest.spyOn(BackHandler, 'addEventListener').mockReturnValue({ remove: jest.fn() });
    let screen!: TestRenderer.ReactTestRenderer;

    try {
      await act(async () => {
        screen = TestRenderer.create(<WordPickerScreen text="短文本" onComplete={onComplete} />);
      });
      expect(screen.root.findByType(BottomSheetOverlay).props.title).toBe('wordPicker.title');
      const sheet = screen.root.find(
        (node) => node.type === Animated.View && !!node.props.onLayout
      );
      await act(async () => sheet.props.onLayout({ nativeEvent: { layout: { height: 500 } } }));
      expect(timing.mock.calls.map(([, config]) => config?.duration)).toEqual([300, 300]);
      timing.mockClear();
      await act(async () => {
        if (os === 'android') {
          expect(back).toHaveBeenCalledTimes(1);
          const handleBack = back.mock.lastCall![1];
          expect(handleBack({ type: 'hardwareBackPress', timeStamp: 0 })).toBe(true);
          expect(handleBack({ type: 'hardwareBackPress', timeStamp: 0 })).toBe(true);
        } else {
          expect(back).not.toHaveBeenCalled();
          const close = screen.root.findByProps({ accessibilityLabel: 'common.close' }).props
            .onPress;
          close();
          close();
        }
      });
      expect(timing.mock.calls.map(([, config]) => config?.duration)).toEqual([250, 250]);
      expect(onComplete).not.toHaveBeenCalled();
      await act(async () => exitCallback()(true));
      expect(onComplete).toHaveBeenCalledTimes(1);
    } finally {
      act(() => screen?.unmount());
      back.mockRestore();
      Platform.OS = originalOS;
    }
  }
);
