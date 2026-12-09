import React from 'react';
// @ts-expect-error React Native 的 Jest 依赖未附带 renderer 类型声明。
import TestRenderer, { act } from 'react-test-renderer';
import { AccessibilityInfo, Animated, Modal, StyleSheet } from 'react-native';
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

async function layoutSheet() {
  await act(async () => sheet().props.onLayout({ nativeEvent: { layout: { height: 240 } } }));
}

it('等待面板布局后入场，连点两个选项只在退场结束后提交第一次选择', async () => {
  let finish: ((result: { finished: boolean }) => void) | undefined;
  const timing = jest.spyOn(Animated, 'timing').mockImplementation(() => ({
    start: (callback) => {
      finish = callback;
    },
    stop: jest.fn(),
    reset: jest.fn(),
  }));
  const select = jest.fn();
  await open(select);
  expect(root.root.findAllByType(Modal)).toHaveLength(0);
  expect(timing).not.toHaveBeenCalled();
  await layoutSheet();
  expect(timing).toHaveBeenCalledTimes(1);
  const enter = timing.mock.calls[0][1];
  expect(enter.duration).toBe(260);
  expect(enter.easing?.(0.5)).toBeCloseTo(0.875);
  const backdrop = root.root
    .findAllByType(Animated.View)
    .find((node: { props: { pointerEvents?: string } }) => node.props.pointerEvents === 'none');
  const shade = StyleSheet.flatten(backdrop.props.style);
  expect(shade).toMatchObject(StyleSheet.absoluteFill);
  expect(shade.transform).toBeUndefined();
  const progress = timing.mock.calls[0][0] as Animated.Value;
  const [{ translateY }] = StyleSheet.flatten(sheet().props.style).transform;
  for (const fraction of [1, 0.5, 0]) {
    act(() => progress.setValue(fraction));
    expect(translateY.__getValue()).toBe(240 * fraction);
    expect(shade.opacity.__getValue()).toBe(1 - fraction);
  }
  await act(async () => {
    root.root.findByProps({ testID: 'server-select-option-b' }).props.onPress();
    root.root.findByProps({ testID: 'server-select-option-a' }).props.onPress();
  });
  expect(select).not.toHaveBeenCalled();
  const exit = timing.mock.calls[1][1];
  expect(exit.duration).toBe(260);
  expect(exit.easing?.(0.5)).toBeCloseTo(0.5);
  await act(async () => finish?.({ finished: true }));
  expect(select.mock.calls).toEqual([['b']]);
  expect(root.root.findAllByProps({ testID: 'server-select-option-b' })).toHaveLength(0);
});

it('减少动态效果时，点关闭取消后可再次选服', async () => {
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  const timing = jest.spyOn(Animated, 'timing');
  const checkOpen = async () => {
    await layoutSheet();
    const [{ translateY }] = StyleSheet.flatten(sheet().props.style).transform;
    expect(translateY.__getValue()).toBe(0);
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
