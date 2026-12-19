import { act, render, fireEvent, type RenderResult } from '@testing-library/react-native';
import { hostNodes } from '../helpers/renderer';
import { exitCallback, timing } from '../helpers/bottomSheet';
import { ReduceMotion } from 'react-native-reanimated';
import { AccessibilityInfo, StyleSheet } from 'react-native';
import { NavigationOverlayHost } from '@/components/NavigationOverlay';
import { ServerSelect } from '@/components/ServerSelect';

jest.mock('react-native/Libraries/Components/Touchable/TouchableOpacity', () => ({
  __esModule: true,
  default: 'TouchableOpacity',
}));
jest.mock('react-native-feather', () => ({ X: 'X', ChevronDown: 'ChevronDown', Check: 'Check' }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 16 }) }));

const servers = ['a', 'b'].map((id) => ({ id, type: 'webdav' as const, url: id }));
let root: RenderResult;

afterEach(async () => {
  await root?.unmount();
  jest.restoreAllMocks();
  timing.mockClear();
});

async function open(onSelect: (id: string) => void) {
  root = await render(
    <NavigationOverlayHost>
      <ServerSelect servers={servers} selectedServerId="a" onSelect={onSelect} />
    </NavigationOverlayHost>
  );
  await fireEvent.press(root.getByTestId('server-select'));
}

function sheet() {
  return hostNodes(root, 'AnimatedSheetView').find((node) => !!node.props.onLayout)!;
}

function easingAtHalf(index: number) {
  const easing = timing.mock.calls[index][1]?.easing;
  if (typeof easing !== 'function') {
    throw new Error('未设置面板缓动函数');
  }
  return easing(0.5);
}

async function layoutSheet(height = 240) {
  await fireEvent.layout(sheet(), { height });
}

it('等待面板布局后入场，连点两个选项只在退场结束后提交第一次选择', async () => {
  const select = jest.fn();
  await open(select);
  expect(hostNodes(root, 'Modal')).toHaveLength(0);
  expect(timing).not.toHaveBeenCalled();
  timing.mockReturnValueOnce(0.5).mockReturnValueOnce(0.4);
  await layoutSheet();
  expect(timing).toHaveBeenCalledTimes(2);
  const enter = timing.mock.calls[0][1]!;
  expect(timing.mock.calls.map(([target]) => target)).toEqual([0, 1]);
  expect(enter.duration).toBe(300);
  expect(easingAtHalf(0)).toBeCloseTo(0.875);
  const backdrop = hostNodes(root, 'AnimatedSheetView').find(
    (node) => node.props.pointerEvents === 'none'
  )!;
  const shade = StyleSheet.flatten(backdrop.props.style);
  expect(shade).toMatchObject(StyleSheet.absoluteFill);
  expect(shade.transform).toBeUndefined();
  expect(shade.opacity).toBe(0.4);
  expect(StyleSheet.flatten(sheet().props.style).transform).toEqual([{ translateY: 120 }]);
  await layoutSheet(320);
  expect(StyleSheet.flatten(sheet().props.style).transform).toEqual([{ translateY: 160 }]);
  expect(timing).toHaveBeenCalledTimes(2);
  timing.mockClear();
  const first = root.getByTestId('server-select-option-b');
  const second = root.getByTestId('server-select-option-a');
  // 在退场更新提交之前，同一批次触发两次点击。
  await act(() => {
    first.props.onPress();
    second.props.onPress();
  });
  expect(select).not.toHaveBeenCalled();
  const exit = timing.mock.calls[1][1]!;
  expect(exit.duration).toBe(250);
  expect(easingAtHalf(1)).toBeCloseTo(0.125);
  await act(async () => exitCallback()(true));
  expect(select.mock.calls).toEqual([['b']]);
  expect(
    root.queryAllByTestId('server-select-option-b', { includeHiddenElements: true })
  ).toHaveLength(0);
});

it('减少动态效果时，点关闭取消后可再次选服', async () => {
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);

  const checkOpen = async () => {
    await layoutSheet();
    const [{ translateY }] = StyleSheet.flatten(sheet().props.style).transform;
    expect(translateY).toBe(0);
    expect(timing).not.toHaveBeenCalled();
  };
  const select = jest.fn();
  await open(select);
  await checkOpen();
  await fireEvent.press(root.getByLabelText('common.close'));
  expect(select).not.toHaveBeenCalled();
  await fireEvent.press(root.getByTestId('server-select'));
  await checkOpen();
  await fireEvent.press(root.getByTestId('server-select-option-b'));
  expect(select.mock.calls).toEqual([['b']]);
});

it('运行中关闭减少动态效果后，面板和遮罩都按最新系统设置播放动画', async () => {
  const preference = jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  await open(jest.fn());
  await layoutSheet();
  expect(timing).not.toHaveBeenCalled();

  preference.mockResolvedValue(false);
  await fireEvent.press(root.getByLabelText('common.close'));
  await act(async () => exitCallback()(true));
  await fireEvent.press(root.getByTestId('server-select'));
  await layoutSheet();
  expect(timing).toHaveBeenCalledTimes(4);
  for (const [, config] of timing.mock.calls) {
    expect(config?.reduceMotion).toBe(ReduceMotion.Never);
  }
});
