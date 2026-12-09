import React from 'react';
// @ts-expect-error React Native 的 Jest 依赖提供 renderer，但未附带类型声明。
import TestRenderer, { act } from 'react-test-renderer';
import {
  AccessibilityInfo,
  Animated,
  BackHandler,
  FlatList,
  Keyboard,
  Modal,
  Platform,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { NavigationOverlayHost } from '@/components/NavigationOverlay';
import { TransferQueueModal } from '@/components/TransferQueueModal';

jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 16 }) }));
jest.mock('react-native-feather', () => ({
  X: 'X',
  Upload: 'Upload',
  Download: 'Download',
  AlertCircle: 'AlertCircle',
  Clock: 'Clock',
  CheckCircle: 'CheckCircle',
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('@/utils', () => ({ formatFileSize: (bytes: number) => `${bytes} B` }));
jest.mock('@/services/history/HistoryTransferQueue', () => ({
  getHistoryTransferQueue: jest.fn(),
}));
jest.mock('@/stores/transferQueueStore', () => ({
  useTransferQueueStore: () => ({
    tasks: [mockTask],
    subscribe: mockSubscribe,
    pendingCount: 0,
    activeCount: 1,
  }),
}));

const closeQueue = jest.fn();
const restoreFocus = jest.fn();
const mockSubscribe = jest.fn(() => jest.fn());
let mockTask = {
  profileId: 'image',
  displayName: 'image.png',
  type: 'download',
  status: 'running',
  progress: -1,
  bytesTransferred: 8192,
  totalBytes: -1,
};
const testGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
let previousActEnvironment: boolean | undefined;
let root: ReturnType<typeof TestRenderer.create>;
const start = jest.fn();
const stop = jest.fn();

beforeEach(() => {
  previousActEnvironment = testGlobal.IS_REACT_ACT_ENVIRONMENT;
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  mockTask = {
    ...mockTask,
    status: 'running',
    progress: -1,
    bytesTransferred: 8192,
    totalBytes: -1,
  };
  jest.spyOn(Animated, 'loop').mockReturnValue({ start, stop, reset: jest.fn() });
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  jest.restoreAllMocks();
  jest.clearAllMocks();
  testGlobal.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
});

async function render(visible = true, covered = false) {
  await act(async () => {
    const screen = (
      <NavigationOverlayHost covered={covered}>
        <Text testID="navigation">navigation</Text>
        <TransferQueueModal
          visible={visible}
          onClose={closeQueue}
          onRestoreAccessibilityFocus={restoreFocus}
        />
      </NavigationOverlayHost>
    );
    if (root) {
      root.update(screen);
    } else {
      root = TestRenderer.create(screen);
    }
  });
}

it('未知总大小时滚动显示，不伪装成固定百分比，并继续更新已传输字节数', async () => {
  await render();
  const bar = root.root.findByProps({ accessibilityRole: 'progressbar' });
  expect(bar.props.accessibilityValue).toEqual({ text: 'transfer.unknownTotalSize' });
  await act(async () => bar.props.onLayout({ nativeEvent: { layout: { width: 200 } } }));
  expect(start).toHaveBeenCalledTimes(1);
  expect(Animated.loop).toHaveBeenCalledTimes(1);
  mockTask = { ...mockTask, bytesTransferred: 16384 };
  await render();
  expect(JSON.stringify(root.toJSON())).toContain('16384 B');
  expect(start).toHaveBeenCalledTimes(1);
  await render(false);
  expect(stop).toHaveBeenCalledTimes(1);
});

it('获得总大小后停止滚动，改为实际进度', async () => {
  await render();
  const bar = root.root.findByProps({ accessibilityRole: 'progressbar' });
  await act(async () => bar.props.onLayout({ nativeEvent: { layout: { width: 200 } } }));
  mockTask = { ...mockTask, progress: 50, bytesTransferred: 16384, totalBytes: 32768 };
  await render();
  expect(stop).toHaveBeenCalledTimes(1);
  expect(
    root.root.findAll(
      (node: { props: { style?: StyleProp<ViewStyle> } }) =>
        StyleSheet.flatten(node.props.style)?.width === '50%'
    ).length
  ).toBeGreaterThan(0);
});

it('任务结束后停止动画', async () => {
  await render();
  const bar = root.root.findByProps({ accessibilityRole: 'progressbar' });
  await act(async () => bar.props.onLayout({ nativeEvent: { layout: { width: 200 } } }));
  mockTask = { ...mockTask, status: 'completed', progress: 100 };
  await render();
  expect(stop).toHaveBeenCalledTimes(1);
});

it('快捷卡片覆盖队列时保留列表实例，关闭卡片后恢复队列交互', async () => {
  await render();
  expect(root.root.findAllByType(Modal)).toHaveLength(0);
  const list = root.root.findByType(FlatList);
  const layer = () =>
    root.root
      .findAllByType(View)
      .find(
        (node: { props: { onAccessibilityEscape?: () => void } }) =>
          node.props.onAccessibilityEscape
      );
  expect(layer().props.pointerEvents).toBe('auto');
  await render(true, true);
  expect(layer().props.pointerEvents).toBe('none');
  expect(layer().props.accessibilityElementsHidden).toBe(true);
  expect(root.root.findByType(FlatList)).toBe(list);
  await render();
  expect(layer().props.pointerEvents).toBe('auto');
  expect(root.root.findByType(FlatList)).toBe(list);
});

it('Android 只允许未被快捷卡片覆盖的队列处理返回键', async () => {
  const originalOS = Platform.OS;
  Platform.OS = 'android';
  const remove = jest.fn();
  const subscribe = jest.spyOn(BackHandler, 'addEventListener').mockReturnValue({ remove });
  try {
    await render();
    expect(subscribe).toHaveBeenCalledTimes(1);
    await render(true, true);
    expect(remove).toHaveBeenCalledTimes(1);
    await render();
    expect(subscribe).toHaveBeenCalledTimes(2);
    const [, goBack] = subscribe.mock.calls[1];
    expect(goBack()).toBe(true);
    expect(closeQueue).toHaveBeenCalledTimes(1);
  } finally {
    Platform.OS = originalOS;
  }
});

it('退场动画被其他浮层打断，队列仍能卸载并再次打开', async () => {
  let finish: ((result: { finished: boolean }) => void) | undefined;
  jest.spyOn(Animated, 'timing').mockImplementation(() => ({
    start: (callback) => {
      finish = callback;
    },
    stop: jest.fn(),
    reset: jest.fn(),
  }));
  await render();
  await render(false);
  await act(async () => finish?.({ finished: false }));
  expect(root.root.findAllByType(FlatList)).toHaveLength(0);
  await render();
  expect(root.root.findAllByType(FlatList)).toHaveLength(1);
});

it('打开队列时收起搜索键盘，快捷卡片切换不会再次收起键盘', async () => {
  const dismiss = jest.spyOn(Keyboard, 'dismiss');
  await render(false);
  expect(dismiss).not.toHaveBeenCalled();
  await render();
  await render(true, true);
  await render();
  expect(dismiss).toHaveBeenCalledTimes(1);
});

it('从请求关闭直到退场结束，导航始终不能点击且不进入读屏焦点', async () => {
  let finish: ((result: { finished: boolean }) => void) | undefined;
  jest.spyOn(Animated, 'timing').mockImplementation(() => ({
    start: (callback) => {
      finish = callback;
    },
    stop: jest.fn(),
    reset: jest.fn(),
  }));
  const navigation = () => {
    let node = root.root.findByProps({ testID: 'navigation' });
    while (node.props.pointerEvents === undefined) {
      node = node.parent;
    }
    return node;
  };
  await render();
  await render(false);
  expect(navigation().props.pointerEvents).toBe('none');
  expect(navigation().props.accessibilityElementsHidden).toBe(true);
  await act(async () => finish?.({ finished: true }));
  expect(navigation().props.pointerEvents).toBe('auto');
  expect(navigation().props.accessibilityElementsHidden).toBe(false);
});

it('减少动态效果时直接显示和关闭面板', async () => {
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  const timing = jest.spyOn(Animated, 'timing');
  await render();
  expect(root.root.findAllByType(FlatList)).toHaveLength(1);
  await render(false);
  expect(root.root.findAllByType(FlatList)).toHaveLength(0);
  expect(timing).not.toHaveBeenCalled();
});

it.each(['ios', 'android'] as const)(
  '%s 读屏开启时，队列和快捷卡片都退场后才归还焦点',
  async (os) => {
    const originalOS = Platform.OS;
    Platform.OS = os;
    try {
      jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(true);
      jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
      await render();
      await render(false, true);
      expect(restoreFocus).not.toHaveBeenCalled();
      await render(false);
      expect(restoreFocus).toHaveBeenCalledTimes(1);
    } finally {
      Platform.OS = originalOS;
    }
  }
);
