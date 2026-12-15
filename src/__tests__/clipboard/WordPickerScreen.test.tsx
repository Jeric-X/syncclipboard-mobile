import { act, render, fireEvent, type RenderResult } from '@testing-library/react-native';
import { hostNodes } from '../helpers/renderer';
import { BackHandler, Platform } from 'react-native';
import { exitCallback, timing } from '../helpers/bottomSheet';
import { WordPickerScreen } from '@/screens/WordPickerScreen';

jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/services/clipboard/LocalClipboard', () => ({ localClipboard: {} }));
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
      screen = await render(<WordPickerScreen text="短文本" onComplete={onComplete} />);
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
