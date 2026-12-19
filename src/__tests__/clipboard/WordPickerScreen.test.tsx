import { act, render, fireEvent, type RenderResult } from '@testing-library/react-native';
import { hostNodes } from '../helpers/renderer';
import { BackHandler, Platform, StyleSheet } from 'react-native';
import { exitCallback, timing } from '../helpers/bottomSheet';
import {
  GestureStateManager,
  type GestureTouchEvent,
  type NativeGesture,
  type PanGesture,
} from 'react-native-gesture-handler';
import { createGestureController } from 'react-native-gesture-handler/jest-utils';
import { useScrollOffset } from 'react-native-reanimated';
import { NavigationOverlayHost } from '@/components/NavigationOverlay';
import { localClipboard } from '@/services/clipboard/LocalClipboard';
import { WordPickerScreen } from '@/screens/WordPickerScreen';

jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/services/clipboard/LocalClipboard', () => ({
  localClipboard: { copyText: jest.fn() },
}));
jest.mock('segmentit', () => ({
  Segment: class {},
  useDefault: () => ({ doSegment: (text: string) => [{ w: text }] }),
}));
jest.mock('react-native/Libraries/Components/Touchable/TouchableOpacity', () => ({
  __esModule: true,
  default: 'TouchableOpacity',
}));
jest.mock('react-native-feather', () => ({ X: 'X' }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 34 }) }));

function renderPicker(onComplete: () => void) {
  return render(
    <NavigationOverlayHost>
      <WordPickerScreen text="短文本" onComplete={onComplete} />
    </NavigationOverlayHost>
  );
}

it.each(['android', 'ios'] as const)(
  '%s 分词面板和遮罩沿用进退场时长，连续关闭仅在退场完成后通知一次',
  async (os) => {
    const originalOS = Platform.OS;
    Platform.OS = os;
    timing.mockClear();
    const onComplete = jest.fn();
    const back = jest.spyOn(BackHandler, 'addEventListener').mockReturnValue({ remove: jest.fn() });
    let screen!: RenderResult;

    try {
      screen = await renderPicker(onComplete);
      expect(screen.getByText('wordPicker.title')).toBeOnTheScreen();
      const sheet = hostNodes(screen, 'AnimatedSheetView').find((node) => !!node.props.onLayout)!;
      await fireEvent.layout(sheet, { height: 500 });
      expect(timing.mock.calls.map(([, config]) => config?.duration)).toEqual([300, 300]);
      timing.mockClear();
      if (os === 'android') {
        expect(back).toHaveBeenCalledTimes(1);
        const handleBack = back.mock.lastCall![1];
        await act(() => {
          expect(handleBack({ type: 'hardwareBackPress', timeStamp: 0 })).toBe(true);
          expect(handleBack({ type: 'hardwareBackPress', timeStamp: 0 })).toBe(true);
        });
      } else {
        expect(back).not.toHaveBeenCalled();
        // 退场后面板会拦截点击，在同一次更新中触发两次关闭请求。
        const close = screen.getByLabelText('common.close').props.onPress;
        await act(() => {
          close();
          close();
        });
      }
      expect(timing.mock.calls.map(([, config]) => config?.duration)).toEqual([250, 250]);
      expect(onComplete).not.toHaveBeenCalled();
      await act(async () => exitCallback()(true));
      expect(onComplete).toHaveBeenCalledTimes(1);
    } finally {
      await screen?.unmount();
      back.mockRestore();
      Platform.OS = originalOS;
    }
  }
);

it('分词和预览各自判断起始位置，滚回顶部不误关，另一处可直接下拉收起', async () => {
  const onComplete = jest.fn();
  const screen = await renderPicker(onComplete);
  const fail = jest.spyOn(GestureStateManager, 'fail').mockImplementation(() => {});
  try {
    const sheet = hostNodes(screen, 'AnimatedSheetView').find((node) => !!node.props.onLayout)!;
    await fireEvent.layout(sheet, { height: 500 });
    const detectors = hostNodes(screen, 'SheetGesture');
    expect(detectors).toHaveLength(3);
    const [pan, preview, words] = detectors.map((node) => node.props.gesture) as [
      PanGesture,
      NativeGesture,
      NativeGesture,
    ];
    expect(preview.config.shouldCancelWhenOutside).toBe(false);
    expect(preview.gestureRelations.waitFor).toEqual([pan.handlerTag]);
    expect(words.gestureRelations.waitFor).toEqual([pan.handlerTag]);
    const drag = createGestureController(pan);
    const previewOffset = jest.mocked(useScrollOffset).mock.results.at(-2)!.value;
    const touch = { handlerTag: pan.handlerTag, numberOfTouches: 1 } as GestureTouchEvent;
    previewOffset.value = 60;
    drag.begin();
    preview.config.onTouchesDown?.(touch);
    previewOffset.value = 0;
    pan.config.onTouchesMove?.(touch);
    expect(fail).toHaveBeenCalledWith(pan.handlerTag);
    drag.fail();
    fail.mockClear();

    previewOffset.value = 60;
    drag.begin();
    words.config.onTouchesDown?.(touch);
    pan.config.onTouchesMove?.(touch);
    expect(fail).not.toHaveBeenCalled();
    drag.activate();
    drag.update({ translationY: 120 });
    const offset = () => StyleSheet.flatten(sheet.props.style).transform[0].translateY;
    expect(offset()).toBe(120);
    drag.cancel({ translationY: 120 });
    expect(offset()).toBe(0);
    expect(onComplete).not.toHaveBeenCalled();

    drag.begin();
    drag.activate();
    drag.update({ translationY: 20 });
    drag.end({ translationY: 20, velocityY: 150 });
    expect(offset()).toBe(0);
    timing.mockClear();
    drag.begin();
    words.config.onTouchesDown?.(touch);
    drag.activate();
    drag.update({ translationY: 120 });
    await act(() => drag.end({ translationY: 120, velocityY: 0 }));
    expect(onComplete).not.toHaveBeenCalled();
    await act(() => exitCallback()(true));
    expect(onComplete).toHaveBeenCalledTimes(1);
  } finally {
    fail.mockRestore();
    await screen.unmount();
  }
});

it.each(['android', 'ios'] as const)(
  '%s 复制失败保留选区，原样重试成功后才收起分词面板',
  async (os) => {
    const originalOS = Platform.OS;
    Platform.OS = os;
    const onComplete = jest.fn();
    const copy = jest.mocked(localClipboard.copyText);
    copy
      .mockReset()
      .mockRejectedValueOnce(new Error('clipboard.copyFailed'))
      .mockRejectedValueOnce(new Error())
      .mockResolvedValueOnce();
    let screen!: RenderResult;
    try {
      screen = await renderPicker(onComplete);
      const sheet = hostNodes(screen, 'AnimatedSheetView').find((node) => !!node.props.onLayout)!;
      await fireEvent.layout(sheet, { height: 500 });
      await fireEvent.press(screen.getByText('wordPicker.byChar'));
      await fireEvent.press(screen.getByText('本'));
      await fireEvent.press(screen.getByText('短'));
      timing.mockClear();

      await fireEvent.press(screen.getByText('common.copy'));
      expect(copy).toHaveBeenCalledWith('短本');
      expect(screen.getByText('短本')).toBeOnTheScreen();
      const firstBanner = screen.getByText('clipboard.copyFailed');
      await fireEvent.press(screen.getByText('common.copy'));
      expect(firstBanner).not.toBeOnTheScreen();
      expect(screen.getByText('clipboard.copyFailed')).toBeOnTheScreen();
      expect(timing).not.toHaveBeenCalled();
      expect(onComplete).not.toHaveBeenCalled();

      await fireEvent.press(screen.getByText('common.copy'));
      expect(copy).toHaveBeenNthCalledWith(3, '短本');
      expect(onComplete).not.toHaveBeenCalled();
      await act(() => exitCallback()(true));
      expect(onComplete).toHaveBeenCalledTimes(1);
    } finally {
      await screen?.unmount();
      Platform.OS = originalOS;
    }
  }
);
