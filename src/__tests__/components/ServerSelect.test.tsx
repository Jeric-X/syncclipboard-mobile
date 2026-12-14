import React from 'react';
// @ts-expect-error React Native 的 Jest 依赖未附带 renderer 类型声明。
import TestRenderer, { act } from 'react-test-renderer';
import { exitCallback, timing } from '../../../test/helpers/bottomSheet';
import Animated, { ReduceMotion } from 'react-native-reanimated';
import { AccessibilityInfo, Modal, StyleSheet } from 'react-native';
import { NavigationOverlayHost } from '@/components/NavigationOverlay';
import { ServerSelect } from '@/components/ServerSelect';

jest.mock('react-native-feather', () => ({ X: 'X', ChevronDown: 'ChevronDown', Check: 'Check' }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 16 }) }));

const servers = ['a', 'b'].map((id) => ({ id, type: 'webdav' as const, url: id }));
const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
let previous: boolean | undefined;
let root: ReturnType<typeof TestRenderer.create>;

beforeEach(() => {
  previous = environment.IS_REACT_ACT_ENVIRONMENT;
  environment.IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  act(() => root?.unmount());
  jest.restoreAllMocks();
  timing.mockClear();
  environment.IS_REACT_ACT_ENVIRONMENT = previous;
});

async function open(onSelect: (id: string) => void) {
  await act(async () => {
    root = TestRenderer.create(
      <NavigationOverlayHost>
        <ServerSelect servers={servers} selectedServerId="a" onSelect={onSelect} />
      </NavigationOverlayHost>
    );
  });
  await act(async () => root.root.findByProps({ testID: 'server-select' }).props.onPress());
}

function sheet() {
  return root.root
    .findAllByType(Animated.View)
    .find((node: { props: { onLayout?: unknown } }) => !!node.props.onLayout);
}

function easingAtHalf(index: number) {
  const easing = timing.mock.calls[index][1]?.easing;
  if (typeof easing !== 'function') {
    throw new Error('未设置面板缓动函数');
  }
  return easing(0.5);
}

async function layoutSheet(height = 240) {
  await act(async () => sheet().props.onLayout({ nativeEvent: { layout: { height } } }));
}

it('等待面板布局后入场，连点两个选项只在退场结束后提交第一次选择', async () => {
  const select = jest.fn();
  await open(select);
  expect(root.root.findAllByType(Modal)).toHaveLength(0);
  expect(timing).not.toHaveBeenCalled();
  timing.mockReturnValueOnce(0.5).mockReturnValueOnce(0.4);
  await layoutSheet();
  expect(timing).toHaveBeenCalledTimes(2);
  const enter = timing.mock.calls[0][1]!;
  expect(timing.mock.calls.map(([target]) => target)).toEqual([0, 1]);
  expect(enter.duration).toBe(300);
  expect(easingAtHalf(0)).toBeCloseTo(0.875);
  const backdrop = root.root
    .findAllByType(Animated.View)
    .find((node: { props: { pointerEvents?: string } }) => node.props.pointerEvents === 'none');
  const shade = StyleSheet.flatten(backdrop.props.style);
  expect(shade).toMatchObject(StyleSheet.absoluteFill);
  expect(shade.transform).toBeUndefined();
  expect(shade.opacity).toBe(0.4);
  expect(StyleSheet.flatten(sheet().props.style).transform).toEqual([{ translateY: 120 }]);
  await layoutSheet(320);
  expect(StyleSheet.flatten(sheet().props.style).transform).toEqual([{ translateY: 160 }]);
  expect(timing).toHaveBeenCalledTimes(2);
  timing.mockClear();
  await act(async () => {
    root.root.findByProps({ testID: 'server-select-option-b' }).props.onPress();
    root.root.findByProps({ testID: 'server-select-option-a' }).props.onPress();
  });
  expect(select).not.toHaveBeenCalled();
  const exit = timing.mock.calls[1][1]!;
  expect(exit.duration).toBe(250);
  expect(easingAtHalf(1)).toBeCloseTo(0.125);
  await act(async () => exitCallback()(true));
  expect(select.mock.calls).toEqual([['b']]);
  expect(root.root.findAllByProps({ testID: 'server-select-option-b' })).toHaveLength(0);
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
  await act(async () =>
    root.root.findByProps({ accessibilityLabel: 'common.close' }).props.onPress()
  );
  expect(select).not.toHaveBeenCalled();
  await act(async () => root.root.findByProps({ testID: 'server-select' }).props.onPress());
  await checkOpen();
  await act(async () =>
    root.root.findByProps({ testID: 'server-select-option-b' }).props.onPress()
  );
  expect(select.mock.calls).toEqual([['b']]);
});

it('运行中关闭减少动态效果后，面板和遮罩都按最新系统设置播放动画', async () => {
  const preference = jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  await open(jest.fn());
  await layoutSheet();
  expect(timing).not.toHaveBeenCalled();

  preference.mockResolvedValue(false);
  await act(async () =>
    root.root.findByProps({ accessibilityLabel: 'common.close' }).props.onPress()
  );
  await act(async () => exitCallback()(true));
  await act(async () => root.root.findByProps({ testID: 'server-select' }).props.onPress());
  await layoutSheet();
  expect(timing).toHaveBeenCalledTimes(4);
  for (const [, config] of timing.mock.calls) {
    expect(config?.reduceMotion).toBe(ReduceMotion.Never);
  }
});
