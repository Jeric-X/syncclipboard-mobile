import { act, fireEvent, render, type RenderResult } from '@testing-library/react-native';
import { hostNode, hostNodes } from '../helpers/renderer';
import {
  AccessibilityInfo,
  Animated,
  BackHandler,
  Keyboard,
  Platform,
  StyleSheet,
  Text,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { exitCallback, timing } from '../helpers/bottomSheet';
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

const accessibility = jest.mocked(AccessibilityInfo);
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
let root: RenderResult | undefined;
const start = jest.fn();
const stop = jest.fn();

beforeEach(() => {
  accessibility.isReduceMotionEnabled.mockResolvedValue(false);
  accessibility.isScreenReaderEnabled.mockResolvedValue(false);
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
  await root?.unmount();
  root = undefined;
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

function mountedRoot() {
  if (!root) {
    throw new Error('传输队列尚未挂载');
  }
  return root;
}

async function renderQueue(visible = true, covered = false) {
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
    await root.rerender(screen);
  } else {
    root = await render(screen);
  }
}

async function layoutProgressBar() {
  const bars = mountedRoot().container.queryAll(
    (node) => node.props.accessibilityRole === 'progressbar'
  );
  expect(bars).toHaveLength(1);
  await fireEvent.layout(bars[0], { width: 200 });
}

it('获得总大小后停止滚动，改为实际进度', async () => {
  await renderQueue();
  await layoutProgressBar();
  mockTask = { ...mockTask, progress: 50, bytesTransferred: 16384, totalBytes: 32768 };
  await renderQueue();
  expect(stop).toHaveBeenCalledTimes(1);
  expect(
    mountedRoot().container.queryAll(
      (node: { props: { style?: StyleProp<ViewStyle> } }) =>
        StyleSheet.flatten(node.props.style)?.width === '50%'
    ).length
  ).toBeGreaterThan(0);
});

it('任务结束后停止动画', async () => {
  await renderQueue();
  await layoutProgressBar();
  mockTask = { ...mockTask, status: 'completed', progress: 100 };
  await renderQueue();
  expect(stop).toHaveBeenCalledTimes(1);
});

it('快捷卡片覆盖队列时保留列表实例，关闭卡片后恢复队列交互', async () => {
  await renderQueue();
  expect(hostNodes(mountedRoot(), 'Modal')).toHaveLength(0);
  const list = hostNode(mountedRoot(), 'RCTScrollView');
  const layer = () =>
    mountedRoot().container.queryAll((node) => !!node.props.onAccessibilityEscape)[0];
  expect(layer().props.pointerEvents).toBe('auto');
  await renderQueue(true, true);
  expect(layer().props.pointerEvents).toBe('none');
  expect(layer().props.accessibilityElementsHidden).toBe(true);
  expect(hostNode(mountedRoot(), 'RCTScrollView')).toBe(list);
  await renderQueue();
  expect(layer().props.pointerEvents).toBe('auto');
  expect(hostNode(mountedRoot(), 'RCTScrollView')).toBe(list);
});

it('Android 只允许未被快捷卡片覆盖的队列处理返回键', async () => {
  const originalOS = Platform.OS;
  Platform.OS = 'android';
  const remove = jest.fn();
  const subscribe = jest.spyOn(BackHandler, 'addEventListener').mockReturnValue({ remove });
  try {
    await renderQueue();
    expect(subscribe).toHaveBeenCalledTimes(1);
    await renderQueue(true, true);
    expect(remove).toHaveBeenCalledTimes(1);
    await renderQueue();
    expect(subscribe).toHaveBeenCalledTimes(2);
    const [, goBack] = subscribe.mock.calls[1];
    expect(goBack({ type: 'hardwareBackPress', timeStamp: 0 })).toBe(true);
    expect(closeQueue).toHaveBeenCalledTimes(1);
  } finally {
    Platform.OS = originalOS;
  }
});

it('退场动画被其他浮层打断，队列仍能卸载并再次打开', async () => {
  await renderQueue();
  await renderQueue(false);
  await act(async () => exitCallback()(false));
  expect(hostNodes(mountedRoot(), 'RCTScrollView')).toHaveLength(0);
  await renderQueue();
  expect(hostNodes(mountedRoot(), 'RCTScrollView')).toHaveLength(1);
});

it('退场尚未完成就重新打开时，旧回调不能关闭新面板', async () => {
  await renderQueue();
  await renderQueue(false);
  const previousExit = exitCallback();
  await renderQueue();
  await act(async () => previousExit(true));
  expect(hostNodes(mountedRoot(), 'RCTScrollView')).toHaveLength(1);
  expect(restoreFocus).not.toHaveBeenCalled();
});

it('打开队列时收起搜索键盘，快捷卡片切换不会再次收起键盘', async () => {
  const dismiss = jest.spyOn(Keyboard, 'dismiss');
  await renderQueue(false);
  expect(dismiss).not.toHaveBeenCalled();
  await renderQueue();
  await renderQueue(true, true);
  await renderQueue();
  expect(dismiss).toHaveBeenCalledTimes(1);
});

it('从请求关闭直到退场结束，导航始终不能点击且不进入读屏焦点', async () => {
  const navigation = () => {
    let node = mountedRoot().getByTestId('navigation', { includeHiddenElements: true });
    while (node.props.pointerEvents === undefined) {
      if (!node.parent) {
        throw new Error('未找到导航交互层');
      }
      node = node.parent;
    }
    return node;
  };
  await renderQueue();
  await renderQueue(false);
  expect(navigation().props.pointerEvents).toBe('none');
  expect(navigation().props.accessibilityElementsHidden).toBe(true);
  await act(async () => exitCallback()(true));
  expect(navigation().props.pointerEvents).toBe('auto');
  expect(navigation().props.accessibilityElementsHidden).toBe(false);
});

it('减少动态效果时直接显示和关闭面板', async () => {
  accessibility.isReduceMotionEnabled.mockResolvedValue(true);
  await renderQueue();
  expect(hostNodes(mountedRoot(), 'RCTScrollView')).toHaveLength(1);
  await renderQueue(false);
  expect(hostNodes(mountedRoot(), 'RCTScrollView')).toHaveLength(0);
  expect(timing).not.toHaveBeenCalled();
});

it.each(['ios', 'android'] as const)(
  '%s 读屏开启时，队列和快捷卡片都退场后才归还焦点',
  async (os) => {
    const originalOS = Platform.OS;
    Platform.OS = os;
    try {
      accessibility.isScreenReaderEnabled.mockResolvedValue(true);
      accessibility.isReduceMotionEnabled.mockResolvedValue(true);
      await renderQueue();
      await renderQueue(false, true);
      expect(restoreFocus).not.toHaveBeenCalled();
      await renderQueue(false);
      expect(restoreFocus).toHaveBeenCalledTimes(1);
    } finally {
      Platform.OS = originalOS;
    }
  }
);
