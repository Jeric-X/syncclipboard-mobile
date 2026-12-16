import {
  act,
  fireEvent,
  render,
  renderHook,
  within,
  type RenderResult,
} from '@testing-library/react-native';
import type { TestInstance } from 'test-renderer';
import { hostNode, hostNodes } from '../helpers/renderer';
import React from 'react';
import { Animated, AppState, Image, PixelRatio, Platform, StyleSheet, View } from 'react-native';
import 'react-native-gesture-handler/jestSetup';
import {
  GestureStateManager,
  State,
  useManualGesture,
  useSimultaneousGestures,
  type GestureTouchEvent,
  type LongPressGesture,
  type ManualGesture,
  type PanGesture,
  type TapGesture,
} from 'react-native-gesture-handler';
import { createGestureController } from 'react-native-gesture-handler/jest-utils';
import {
  scrollTo,
  useAnimatedReaction,
  useAnimatedStyle,
  withTiming,
} from 'react-native-reanimated';
import * as worklets from 'react-native-worklets';
import {
  GridCell,
  GridIconFrame,
  HistoryGridLayer,
  gridCellAtPoint,
  gridLayerLayout,
  gridLayerPinchAnchor,
} from '@/components/HistoryGridLayer';
import {
  anchoredOffset,
  gridColumnState,
  gridDisplayColumns,
  gridGeometry,
  gridAnchorY,
} from '@/components/historyGridMotion';
import { GridThumbnails } from '@/components/historyGridThumbnails';
import { GridThumbnailDisplay, HistoryImage } from '@/components/HistoryImageTile';
import { HistoryImageGrid, type HistoryGridScrollRef } from '@/components/HistoryImageGrid';
import {
  HistoryCategoryPager,
  useCategorySwipe,
  useImagePageGesture,
} from '@/components/HistoryCategoryPager';
import { gridTouchSample, useHistoryGridTouch } from '@/components/useHistoryGridTouch';
import type { HistoryItem } from '@/types/clipboard';

// React 19 的 ref 由组件接收。每个挂载的图片实例只分配一次播放控制器。
const mockImageHandle = jest.fn<ReturnType<typeof mockAnimation>, [string]>(mockAnimation);
function MockImage({
  ref,
  ...props
}: {
  ref: React.Ref<ReturnType<typeof mockAnimation>>;
  source: { uri: string };
}) {
  const [handle] = React.useState(() => mockImageHandle(props.source.uri));
  React.useImperativeHandle(ref, () => handle, [handle]);
  return React.createElement('ExpoImage', props);
}
function mockReference(uri: string) {
  return { uri, release: jest.fn() };
}
const mockLoad = jest.fn(
  async (
    uri: string,
    _options: { maxWidth: number; maxHeight: number; gifPlaybackFileLimit: number }
  ) => mockReference(uri)
);
jest.mock('expo-image', () => ({
  Image: Object.assign(
    (props: React.ComponentProps<typeof MockImage>) => <MockImage {...props} />,
    {
      loadAsync: (...args: Parameters<typeof mockLoad>) => mockLoad(...args),
    }
  ),
}));
const mockScrollTo = jest.fn();
function MockGridScroll({ ref, ...props }: { ref: React.Ref<{ scrollTo: typeof mockScrollTo }> }) {
  React.useImperativeHandle(ref, () => ({ scrollTo: mockScrollTo }), []);
  return React.createElement('NativeGridScroll', props);
}
beforeEach(() => {
  mockLoad.mockClear();
  jest.spyOn(Image, 'getSize').mockImplementation(async () => ({ width: 2400, height: 2400 }));
  mockImageHandle.mockReset().mockImplementation(mockAnimation);
  mockScrollTo.mockClear();
  jest.mocked(GestureStateManager.activate).mockClear();
  jest.mocked(GestureStateManager.fail).mockClear();
  jest.mocked(GestureStateManager.deactivate).mockClear();
});
jest.mock('@/components/useHistoryGridTouch', () => {
  const actual = jest.requireActual('@/components/useHistoryGridTouch');
  return { ...actual, useHistoryGridTouch: jest.fn(actual.useHistoryGridTouch) };
});
jest.mock('react-native-worklets', () => ({
  __esModule: true,
  scheduleOnUI: (callback: (...args: unknown[]) => void, ...args: unknown[]) => callback(...args),
  scheduleOnRN: (callback: (...args: unknown[]) => void, ...args: unknown[]) => callback(...args),
}));
jest.mock('react-native-gesture-handler', () => {
  const actual = jest.requireActual('react-native-gesture-handler');
  return {
    State: actual.State,
    usePanGesture: actual.usePanGesture,
    useManualGesture: actual.useManualGesture,
    useNativeGesture: actual.useNativeGesture,
    useTapGesture: actual.useTapGesture,
    useLongPressGesture: actual.useLongPressGesture,
    useSimultaneousGestures: actual.useSimultaneousGestures,
    useExclusiveGestures: actual.useExclusiveGestures,
    GestureDetector: 'GestureDetector',
    InterceptingGestureDetector: 'InterceptingGestureDetector',
    VirtualGestureDetector: 'VirtualGestureDetector',
    GestureStateManager: { activate: jest.fn(), fail: jest.fn(), deactivate: jest.fn() },
  };
});
jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: {
    View: 'AnimatedThumbnail',
    Text: 'Text',
    ScrollView: (props: React.ComponentProps<typeof MockGridScroll>) => (
      <MockGridScroll {...props} />
    ),
    createAnimatedComponent: (component: unknown) =>
      component === jest.requireActual('react-native').RefreshControl
        ? 'RefreshControl'
        : component,
  },
  isSharedValue: () => false,
  useComposedEventHandler: jest.fn(),
  useAnimatedScrollHandler: (handler: { onScroll: unknown }) => handler.onScroll,
  Easing: { out: (easing: unknown) => easing, cubic: jest.fn(), quad: jest.fn() },
  useAnimatedProps: (
    read: () => { contentOffset?: unknown; scrollEnabled?: boolean; enabled?: boolean }
  ) => ({
    get scrollEnabled() {
      return read().scrollEnabled;
    },
    get enabled() {
      return read().enabled;
    },
    get contentOffset() {
      return read().contentOffset;
    },
  }),
  useSharedValue: (initial: number) =>
    jest.requireActual('react').useRef({ value: initial }).current,
  ReduceMotion: { Never: 'never' },
  useAnimatedRef: () => jest.requireActual('react').useRef(null),
  scrollTo: jest.fn(),
  cancelAnimation: jest.fn(),
  withTiming: jest.fn((value: number) => value),
  withDelay: (_delay: number, value: number) => value,
  useDerivedValue: (read: () => unknown) => ({
    get value() {
      return read();
    },
  }),
  interpolateColor: jest.fn(() => 'gray'),
  useScrollOffset: () => ({ value: 0 }),
  useAnimatedStyle: jest.fn((read: () => unknown) => read()),
  useAnimatedReaction: jest.fn(),
}));

jest.mock('react-native-screens/experimental', () => ({ SafeAreaView: 'NativeSafeArea' }));
const mockFileSize = jest.fn((_uri: string) => 1024);
jest.mock('expo-file-system', () => ({
  File: class {
    size: number;
    constructor(uri: string) {
      this.size = mockFileSize(uri);
    }
  },
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Icon' }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: { colors: { imagePlaceholder: 'placeholder' } } }),
}));

const item = {
  profileHash: 'test-item',
  fileUri: 'file:///history/item',
  dataName: 'motion.GIF',
} as HistoryItem;

test.each(['motion.GIF', 'image.png', undefined])(
  '缩略图 %s 使用缓存的解码引用，预览仍使用原图',
  async (dataName) => {
    const record = { ...item, dataName };
    const thumbnails = new GridThumbnails();
    thumbnails.ensure(record.fileUri, 120);
    const view = await render(
      <GridThumbnailDisplay.Provider
        value={{
          thumbnails,
          play: true,
          crossfade: false,
          IconFrame: GridIconFrame,
          cellLayout: { value: { scale: 0.75 } },
        }}
      >
        <HistoryImage item={record} />
      </GridThumbnailDisplay.Provider>
    );
    const thumbnail = hostNode(view, 'ExpoImage');
    expect(thumbnail.props.source).toBe(thumbnails.get(item.fileUri!));
    expect(thumbnail.props).toMatchObject({
      allowDownscaling: false,
      enforceEarlyResizing: false,
      autoplay: false,
      transition: 0,
      contentFit: 'cover',
    });
    await view.rerender(<HistoryImage item={item} fullSize />);
    expect(hostNode(view, 'Image').props.resizeMode).toBe('contain');
    await view.unmount();
  }
);

function mockAnimation() {
  return {
    startAnimating: jest.fn().mockResolvedValue(undefined),
    stopAnimating: jest.fn().mockResolvedValue(undefined),
  };
}

function gridData(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    ...item,
    profileHash: String(i),
    fileUri: 'file:///' + i,
  }));
}

function gridLayer(count = 40) {
  const viewport = {
    value: {
      offset: 0,
      columns: 3,
      trailing: false,
      deferSwap: false,
      nativeSize: 100,
      size: 100,
      pivot: 0,
      pivotY: 0,
      correction: 0,
    },
  };
  const viewWindow = {
    value: {
      width: 300,
      offset: 0,
      height: 200,
      lead: 200,
      pinching: false,
      frozen: false,
    },
  };
  const data = gridData(count);
  const props = {
    thumbnails: new GridThumbnails(),
    refreshing: false,
    data,
    viewport,
    viewWindow,
    playAnimations: true,
    renderItem: ({ item: entry }: { item: HistoryItem }) => <HistoryImage item={entry} />,
  } as unknown as React.ComponentProps<typeof HistoryGridLayer>;
  return { props, viewport: viewport.value, window: viewWindow.value, data };
}

test('新列首次露出即补齐，来回缩放按半列切换，跨帧跳列也能跟上', () => {
  const samples = [3, 3.01, 3.49, 3.5, 3.9, 3.51, 3.5, 3.49, 3.3, 3.49, 3.5, 3.6, 3, 4.2, 2.4, 2];
  let columns = 3;
  const result = samples.map((density, i) => {
    columns = gridDisplayColumns(columns, samples[i - 1] ?? density, density);
    return columns;
  });
  expect(result).toEqual([3, 4, 4, 4, 4, 4, 3, 3, 3, 3, 4, 4, 3, 5, 2, 2]);
});

test('整列和半列换图都等目标稳定 300ms，反向撤销，跨列重新计时', () => {
  let state = { columns: 3, confirmed: 3, since: 0 };
  let density = 3;
  const move = (next: number, now: number) => {
    state = gridColumnState(state, density, next, now);
    density = next;
    return state.confirmed;
  };
  expect(move(3.01, 10)).toBe(3);
  expect(move(3.6, 309)).toBe(3);
  expect(move(3.6, 310)).toBe(4);
  expect(move(3.49, 320)).toBe(4);
  expect(move(3.51, 600)).toBe(4);
  expect(move(3.51, 920)).toBe(4);
  expect(move(3.49, 930)).toBe(4);
  expect(move(3.3, 1229)).toBe(4);
  expect(move(3.3, 1230)).toBe(3);
  expect(move(3.51, 1240)).toBe(3);
  expect(move(4.1, 1480)).toBe(3);
  expect(move(4.3, 1779)).toBe(3);
  expect(move(4.3, 1780)).toBe(5);
});

test('一次输入跨过多个布局只呈现起点和终点', () => {
  expect(gridDisplayColumns(2, 2, 4.8)).toBe(5);
  expect(gridDisplayColumns(5, 4.8, 2.3)).toBe(2);
});

// 同一个缩放框内，淡化期间旧图在下、新图在上。
function gridPictures(view: RenderResult) {
  const frames = new Map<TestInstance, TestInstance[]>();
  for (const image of hostNodes(view, 'ExpoImage')) {
    const frame = image.parent!.parent!;
    const group = frames.get(frame) ?? [];
    group.push(image);
    frames.set(frame, group);
  }
  return Array.from(frames.values());
}

test('防抖期间补齐新格子，连续跳列只在最终目标确认时交叉淡化', async () => {
  const { props, viewport, window } = gridLayer();
  const view = await render(<HistoryGridLayer {...props} />);
  const [read, apply] = jest.mocked(useAnimatedReaction).mock.lastCall!;
  const original = gridPictures(view)[3][0];
  await act(() => original.props.onDisplay());
  window.pinching = window.frozen = true;
  viewport.deferSwap = true;
  for (const columns of [4, 5]) {
    viewport.columns = columns;
    viewport.size = 300 / columns;
    await act(() => apply(read(), null));
    const pictures = gridPictures(view);
    expect(pictures[columns]).toHaveLength(1);
    expect(pictures[columns][0]).toBe(original);
    expect(pictures[columns][0].props.source.uri).toBe('file:///3');
    expect(pictures[columns - 1][0].props.source.uri).toBe('file:///' + (columns - 1));
  }
  // 同步改变原索引指向时，不得插入第三张过渡图。
  const reordered = [...props.data];
  [reordered[2], reordered[3]] = [reordered[3], reordered[2]];
  await view.rerender(<HistoryGridLayer {...props} data={reordered} />);
  const held = gridPictures(view)[5];
  expect(held).toHaveLength(1);
  expect(held[0].props.source.uri).toBe('file:///3');
  viewport.deferSwap = false;
  await act(() => apply(read(), null));
  const final = gridPictures(view)[5];
  expect(final.map((image) => image.props.source.uri)).toEqual(['file:///3', 'file:///5']);
  await view.unmount();
});

test('防抖不保留加载失败的占位符，新进入屏幕的缓冲行直接用目标图', async () => {
  const { props, viewport, window } = gridLayer();
  for (let i = 0; i < 3; i++) {
    mockLoad.mockImplementationOnce(async (uri) => mockReference(uri));
  }
  mockLoad.mockRejectedValueOnce(new Error('decode'));
  const view = await render(<HistoryGridLayer {...props} />);
  expect(hostNodes(view, 'Icon')).toHaveLength(1);
  const [read, apply] = jest.mocked(useAnimatedReaction).mock.lastCall!;
  window.pinching = window.frozen = true;
  viewport.columns = 4;
  viewport.deferSwap = true;
  viewport.size = 75;
  await act(() => apply(read(), null));
  const pictures = gridPictures(view);
  // 原第 4 张在新布局首行末尾仍是占位符，因此读取原生图片时跳过该格。
  expect(hostNodes(view, 'Icon')).toHaveLength(1);
  expect(pictures[3][0].props.source.uri).toBe('file:///4');
  expect(pictures[7][0].props.source.uri).toBe('file:///8');
  await view.unmount();
});

test('跨列复用预载引用和同位置原生视图，完全松手后才适配新尺寸', async () => {
  const { props, viewport, window } = gridLayer();
  jest.useFakeTimers();
  const view = await render(<HistoryGridLayer {...props} />);
  try {
    const [read, apply] = jest.mocked(useAnimatedReaction).mock.lastCall!;
    const update = async () => act(() => apply(read(), null));
    await act(() => jest.runAllTimersAsync());
    const initial = hostNodes(view, 'ExpoImage');
    await act(() => initial.forEach((image) => image.props.onDisplay()));
    const fourth = initial[3].props.source;
    const fifth = initial[4].props.source;
    // 3 列，每屏 2 行，当前屏加下方 2 屏。
    expect(mockLoad).toHaveBeenCalledTimes(18);
    mockLoad.mockClear();
    window.pinching = window.frozen = true;
    viewport.columns = 4;
    viewport.size = 75;
    await update();
    const current = gridPictures(view);
    expect(current[4][0]).toBe(initial[3]);
    expect(current[4][0].props.source).toBe(fourth);
    expect(current[3][0].props.source).toBe(fourth);
    expect(current[4][1].props.source).toBe(fifth);
    viewport.columns = 3;
    viewport.trailing = true;
    viewport.size = 90;
    await update();
    const reversed = hostNodes(view, 'ExpoImage');
    expect(reversed[3]).toBe(current[3][0]);
    expect(reversed[3].props.source).toBe(fourth);
    expect(reversed[4].props.source).toBe(fourth);
    expect(gridCellAtPoint(viewport, 280, 120, 40)).toEqual({ columns: 4, index: 7 });
    viewport.trailing = false;
    viewport.columns = 5;
    viewport.size = 60;
    await update();
    viewport.columns = 4;
    viewport.size = 75;
    window.pinching = false;
    await update();
    expect(mockLoad.mock.calls.map(([uri]) => uri)).toEqual(['file:///18', 'file:///19']);
    window.frozen = false;
    viewport.nativeSize = 75;
    await update();
    expect(mockLoad).toHaveBeenCalledWith('file:///3', {
      maxWidth: Math.ceil(PixelRatio.getPixelSizeForLayoutSize(71) / 4) * 4,
      gifPlaybackFileLimit: 30 * 1024 * 1024,
      maxHeight: Math.ceil(PixelRatio.getPixelSizeForLayoutSize(71) / 4) * 4,
    });
    expect(hostNodes(view, 'ExpoImage')[3].props.source).not.toBe(fourth);
    expect(hostNodes(view, 'ExpoImage')[3].props.transition).toBe(0);
  } finally {
    await view.unmount();
    jest.useRealTimers();
  }
});

test('三列缩到五列时新格子直接显示，松手等前景完全覆盖旧图后再换清晰度', async () => {
  const { props, viewport, window } = gridLayer(18);
  // 确保所有图片都按起手尺寸预载，否则新格子可能已经使用目标清晰度。
  jest.useFakeTimers();
  let view: RenderResult;
  try {
    view = await render(<HistoryGridLayer {...props} />);
    await act(() => jest.runAllTimersAsync());
    expect(mockLoad).toHaveBeenCalledTimes(18);
  } finally {
    jest.useRealTimers();
  }
  const [read, apply] = jest.mocked(useAnimatedReaction).mock.lastCall!;
  const initial = hostNodes(view, 'ExpoImage');
  await act(() => initial.forEach((image) => image.props.onDisplay()));
  window.frozen = window.pinching = true;
  viewport.columns = 5;
  viewport.size = 60;
  await act(() => apply(read(), null));
  const pictures = gridPictures(view);
  const added = pictures.filter(([image]) => !initial.includes(image));
  expect(added).toHaveLength(6);
  for (const group of added) {
    expect(group).toHaveLength(1);
    expect(group[0].props.transition).toBe(0);
    expect(StyleSheet.flatten(group[0].parent!.props.style).opacity).toBe(1);
  }
  expect(pictures[5][0]).toBe(initial[3]);
  expect(StyleSheet.flatten(pictures[5][1].parent!.props.style).opacity).toBe(0);
  expect(pictures[5][1].parent!.props.needsOffscreenAlphaCompositing).toBe(true);
  expect(StyleSheet.flatten(pictures[5][1].props.style).backgroundColor).toBe('placeholder');
  expect(StyleSheet.flatten(pictures[5][0].props.style).backgroundColor).toBeUndefined();
  expect(pictures[5][0].parent!.props.needsOffscreenAlphaCompositing).toBe(false);
  const images = pictures.map((group) => group[group.length - 1]);
  const previous = images.map((image) => image.props.source);
  const complete: ((result: { finished: boolean }) => void)[] = [];
  const timing = jest.spyOn(Animated, 'timing').mockImplementation(() => ({
    start: (callback) => {
      if (callback) {
        complete.push(callback);
      }
    },
    stop: jest.fn(),
    reset: jest.fn(),
  }));
  await act(() => images.forEach((image) => image.props.onDisplay()));
  expect(complete).toHaveLength(9);
  expect(timing).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ toValue: 1, duration: 300, useNativeDriver: true })
  );
  window.frozen = window.pinching = false;
  viewport.nativeSize = 60;
  await act(() => apply(read(), null));
  // 高清图已经就绪，立即再次起手也不能重启尚未结束的动画。
  window.frozen = window.pinching = true;
  await act(() => apply(read(), null));
  expect(complete).toHaveLength(9);
  expect(props.thumbnails.canPress(props.data[5].fileUri)).toBe(false);
  const held = gridPictures(view)[5];
  expect(held[0]).toBe(initial[3]);
  expect(held[1]).toBe(images[5]);
  expect(held[1].props.source).toBe(previous[5]);
  expect(StyleSheet.flatten(held[0].parent!.props.style).opacity).toBe(1);
  window.frozen = window.pinching = false;
  await act(() => apply(read(), null));
  await act(() => complete.forEach((finish) => finish({ finished: true })));
  timing.mockRestore();
  const settled = hostNodes(view, 'ExpoImage');
  expect(props.thumbnails.canPress(props.data[5].fileUri)).toBe(true);
  expect(settled).toHaveLength(18);
  settled.forEach((image, i) => {
    expect(image).toBe(images[i]);
    expect(image.props.transition).toBe(0);
    expect(StyleSheet.flatten(image.props.style).backgroundColor).toBeUndefined();
    expect(image.props.source).not.toBe(previous[i]);
    expect(image.props.source.uri).toBe(props.data[i].fileUri);
  });
  await view.unmount();
});

test('松手升级清晰度后，旧尺寸首帧失败时保留底图并尝试新尺寸', async () => {
  const { props, viewport, window } = gridLayer(12);
  const view = await render(<HistoryGridLayer {...props} />);
  const [read, apply] = jest.mocked(useAnimatedReaction).mock.lastCall!;
  const base = gridPictures(view)[3][0];
  await act(() => base.props.onDisplay());
  window.frozen = window.pinching = true;
  viewport.columns = 4;
  viewport.size = 75;
  await act(() => apply(read(), null));
  const front = gridPictures(view)[4][1];
  const old = front.props.source;
  window.frozen = window.pinching = false;
  viewport.nativeSize = 75;
  await act(() => apply(read(), null));
  const current = props.thumbnails.get(old.uri);
  expect(current).not.toBe(old);
  expect(front.props.source).toBe(old);
  await act(() => front.props.onError());
  expect(hostNodes(view, 'Icon')).toHaveLength(0);
  expect(gridPictures(view)[4][0]).toBe(base);
  expect(front.props.source).toBe(current);
  await act(() => front.props.onError());
  expect(hostNodes(view, 'Icon')).toHaveLength(1);
  await view.unmount();
});

test('快速换图只在固定大小的视图内交叉淡化，图片外框独立跟手缩放', async () => {
  const { props, viewport, window } = gridLayer();
  const view = await render(<HistoryGridLayer {...props} />);
  const [read, apply] = jest.mocked(useAnimatedReaction).mock.lastCall!;
  const original = hostNodes(view, 'ExpoImage')[3];
  await act(() => original.props.onDisplay());
  const frame = original.parent!.parent!;
  const style = () => StyleSheet.flatten(frame.props.style);
  const initial = style();
  window.pinching = window.frozen = true;
  for (const columns of [4, 5, 3, 4, 3]) {
    viewport.columns = columns;
    viewport.size = 300 / columns;
    await act(() => apply(read(), null));
    const pictures = gridPictures(view);
    const group = pictures[columns];
    expect(group[0]).toBe(original);
    expect(group).toHaveLength(columns === 3 ? 1 : 2);
    const target = group[group.length - 1];
    expect(target.parent!.parent!).toBe(frame);
    expect(target.props.source.uri).toBe(props.data[columns].fileUri);
    expect(target.props.transition).toBe(0);
    if (columns !== 3) {
      const opacity = StyleSheet.flatten(target.parent!.props.style).opacity;
      expect(opacity).toBe(0);
    }
    expect(style()).toMatchObject({
      width: initial.width,
      height: initial.height,
      left: 0,
      top: 0,
    });
    const scale = (viewport.size - 4) / initial.width;
    expect(style().transform).toEqual([
      { translateX: 2 },
      { translateY: viewport.size + 2 },
      { scale },
    ]);
    expect(style().borderRadius * scale).toBeCloseTo(4);
    const right = StyleSheet.flatten(pictures[columns + 1][0].parent!.parent!.props.style);
    const below = StyleSheet.flatten(pictures[columns * 2][0].parent!.parent!.props.style);
    const edge = scale * initial.width;
    expect(right.transform[0].translateX - style().transform[0].translateX - edge).toBeCloseTo(4);
    expect(below.transform[1].translateY - style().transform[1].translateY - edge).toBeCloseTo(4);
  }
  await view.unmount();
});

test('从一列缩到五列时只为未覆盖的格子补小图，反向缩放不再次加载', async () => {
  const { props, viewport, window } = gridLayer(100);
  viewport.columns = 1;
  viewport.nativeSize = viewport.size = 300;
  jest.useFakeTimers();
  const view = await render(<HistoryGridLayer {...props} />);
  try {
    const [read, apply] = jest.mocked(useAnimatedReaction).mock.lastCall!;
    await act(() => jest.runAllTimersAsync());
    mockLoad.mockClear();
    window.pinching = window.frozen = true;
    viewport.columns = 5;
    viewport.size = 60;
    await act(() => apply(read(), null));
    const edge = PixelRatio.getPixelSizeForLayoutSize(56);
    expect(mockLoad).toHaveBeenCalledTimes(18);
    expect(mockLoad).toHaveBeenCalledWith('file:///2', {
      maxWidth: edge,
      maxHeight: edge,
      gifPlaybackFileLimit: 30 * 1024 * 1024,
    });
    viewport.columns = 4;
    viewport.size = 75;
    await act(() => apply(read(), null));
    expect(mockLoad).toHaveBeenCalledTimes(18);
  } finally {
    await view.unmount();
    jest.useRealTimers();
  }
});

test('残列重新捏合后即使临时补偿已经归零，手指不动仍命中原图', () => {
  const { viewport } = gridLayer();
  const grid = gridGeometry(340, 3.4, 80);
  viewport.trailing = true;
  viewport.offset = 260;
  viewport.pivot = 12;
  viewport.pivotY = gridAnchorY(grid, viewport.pivot);
  expect(gridCellAtPoint(viewport, 320, 490, 80)).toEqual({ columns: 4, index: 19 });
  const anchor = gridLayerPinchAnchor(viewport, 320, 230, 80);
  expect(anchor.index).toBe(19);
  expect(anchor.start.y).toBeCloseTo(460);
  expect(anchor.anchorOnEdge).toBe(true);
  const start = { ...anchor.start, lower: grid.lower, progress: grid.progress };
  const resumed = {
    ...viewport,
    pivot: anchor.index,
    trailingPivot: viewport.pivot,
    pivotY: gridAnchorY(grid, anchor.index, start),
    edgeWeight: 1,
    offset: anchoredOffset(grid, { ...anchor, start }, 230, 500, 80),
  };
  expect(gridLayerLayout(resumed).shiftY).toBeCloseTo(gridLayerLayout(viewport).shiftY);
  expect(gridCellAtPoint(resumed, 320, resumed.offset + 230, 80).index).toBe(anchor.index);
  const almost = gridGeometry(340, 3.0001, 80);
  const almostClosed = gridLayerLayout({
    ...resumed,
    size: almost.size,
    edgeWeight: almost.progress / start.progress,
    pivotY: gridAnchorY(almost, anchor.index, start),
    offset: anchoredOffset(almost, { ...anchor, start }, 230, 500, 80),
  });
  expect(almostClosed.shiftY).toBeCloseTo(0, 0);
  for (const density of [3.45, 3.5, 3.6]) {
    const next = gridGeometry(340, density, 80);
    resumed.columns = gridDisplayColumns(resumed.columns, 3.4, density);
    resumed.trailing = resumed.columns < next.upper;
    resumed.size = next.size;
    resumed.offset = anchoredOffset(next, { ...anchor, start }, 230, 500, 80);
    resumed.pivotY = gridAnchorY(next, anchor.index, start);
    expect(gridCellAtPoint(resumed, 320, resumed.offset + 230, 80).index).toBe(anchor.index);
  }
});

test.each([19, 24])('右侧残列补齐时，起手图片 %i 复用原来那一行的容器', async (pivot) => {
  const { props, viewport, window } = gridLayer(80);
  const edge = pivot === 19;
  const row = edge ? 5 : 8;
  const offset = row * 100 - 240;
  const withEdge = {
    ...viewport,
    pivot,
    trailingPivot: 12,
    trailing: true,
    edgeWeight: edge ? 1 : 0,
    edgeColumns: edge ? 3 : undefined,
    offset,
    pivotY: row * 100 - 40,
  };
  props.viewport = { value: withEdge } as typeof props.viewport;
  window.offset = offset;
  window.height = 500;
  window.pinching = window.frozen = true;
  const view = await render(<HistoryGridLayer {...props} />);
  const [read, apply] = jest.mocked(useAnimatedReaction).mock.lastCall!;
  const focused = () =>
    hostNodes(view, 'ExpoImage').find((node) => node.props.source.uri === 'file:///' + pivot);
  const original = focused();
  expect(original).toBeDefined();
  Object.assign(withEdge, {
    columns: 4,
    trailing: false,
    trailingPivot: pivot,
    edgeWeight: 0,
    size: 340 / 4,
  });
  // 旧格子还在绘制时，焦点在原行。提交后改用四列的行号，两次绘制位置不变。
  const before = gridLayerLayout(withEdge, 3, withEdge.size, 12);
  const after = gridLayerLayout(withEdge);
  expect(before.shiftY + row * withEdge.size).toBeCloseTo(
    after.shiftY + Math.floor(pivot / 4) * withEdge.size
  );
  await act(() => apply(read(), null));
  expect(focused()).toBe(original);
  await view.unmount();
});

test('换列时预载外的目标图片还没准备好，保留原格子的图片', async () => {
  const thumbnails = new GridThumbnails();
  const [first, second] = gridData(2);
  thumbnails.ensure(first.fileUri, 100);
  const tile = (record: HistoryItem, crossfade = true) => (
    <GridThumbnailDisplay.Provider
      value={{
        thumbnails,
        play: false,
        crossfade,
        IconFrame: GridIconFrame,
        cellLayout: { value: { scale: 0.75 } },
      }}
    >
      <HistoryImage item={record} />
    </GridThumbnailDisplay.Provider>
  );
  const view = await render(tile(first));
  const image = hostNode(view, 'ExpoImage');
  await act(() => image.props.onDisplay());
  await view.rerender(tile(second));
  expect(hostNode(view, 'ExpoImage')).toBe(image);
  expect(image.props.source).toBe(thumbnails.get(first.fileUri));
  await view.rerender(tile(second, false));
  expect(thumbnails.canPress(second.fileUri)).toBe(false);
  expect(hostNode(view, 'ExpoImage')).toBe(image);
  await act(async () => thumbnails.ensure(second.fileUri, 100));
  expect(thumbnails.canPress(second.fileUri)).toBe(false);
  const pictures = hostNodes(view, 'ExpoImage');
  expect(pictures[0]).toBe(image);
  expect(pictures[1].props.source).toBe(thumbnails.get(second.fileUri));
  await view.unmount();
});

test('只等屏内已有图的替换引用，重新捏合会推迟整批提交', async () => {
  const thumbnails = new GridThumbnails();
  const data = gridData(3);
  const [first, second, missing] = data;
  thumbnails.ensure(first.fileUri, 300);
  thumbnails.ensure(second.fileUri, 300);
  await act(async () => {});
  const before = data.map((record) => thumbnails.get(record.fileUri));
  const notify = jest.fn();
  thumbnails.subscribe(first.fileUri, notify);
  let finish!: (ref: ReturnType<typeof mockReference>) => void;
  mockLoad.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  data.forEach((record) => thumbnails.ensure(record.fileUri, 200));
  const visible = new Set(data.slice(0, 3).map((entry) => entry.fileUri));
  thumbnails.setWindow(visible, false);
  await act(async () => {});
  expect(thumbnails.get(missing.fileUri)).toBeTruthy();
  expect(thumbnails.get(second.fileUri)).toBe(before[1]);
  thumbnails.setWindow(visible, true);
  notify.mockClear();
  await act(async () => finish(mockReference(first.fileUri)));
  expect(notify).not.toHaveBeenCalled();
  expect(thumbnails.get(first.fileUri)).toBe(before[0]);
  thumbnails.setWindow(visible, false);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(thumbnails.get(first.fileUri)).not.toBe(before[0]);
  expect(thumbnails.get(second.fileUri)).not.toBe(before[1]);
});

test('中段换列提交前用实际格宽计算原点，焦点行不跳动', () => {
  const { viewport } = gridLayer();
  viewport.pivot = 300;
  viewport.pivotY = viewport.offset = 9000;
  viewport.size = 90;
  const layout = gridLayerLayout(viewport, 3, 100);
  expect(layout.shiftY + 100 * layout.size).toBe(9000);
});

test('主布局末行未填满时仍画出能命中的右侧残列', async () => {
  const { props, viewport, window } = gridLayer(16);
  viewport.pivot = 15;
  viewport.pivotY = viewport.offset = window.offset = 500;
  viewport.trailing = true;
  window.pinching = window.frozen = true;
  const view = await render(<HistoryGridLayer {...props} />);
  expect(gridCellAtPoint(viewport, 325, 530, 16).index).toBe(15);
  const images = hostNodes(view, 'ExpoImage');
  expect(images).toHaveLength(2);
  expect(images[1].props.source.uri).toBe('file:///15');
  await view.unmount();
});

test('右侧露出的第 4 列也优先于已排队的屏外预载', async () => {
  const { props, viewport, window, data } = gridLayer(60);
  viewport.trailing = true;
  window.height = 600;
  window.pinching = window.frozen = true;
  const release: (() => void)[] = [];
  for (const entry of data.slice(40, 46)) {
    mockLoad.mockImplementationOnce(
      (uri) => new Promise((resolve) => release.push(() => resolve(mockReference(uri))))
    );
    props.thumbnails.preload(entry.fileUri, 100);
  }
  props.thumbnails.preload(data[46].fileUri, 100);
  const view = await render(<HistoryGridLayer {...props} />);
  expect(release).toHaveLength(6);
  await act(() => release.forEach((finish) => finish()));
  const loaded = mockLoad.mock.calls.map(([uri]) => uri);
  expect(loaded.slice(-1)).toEqual([data[46].fileUri]);
  expect(loaded).toEqual(expect.arrayContaining(['file:///19', 'file:///23']));
  await view.unmount();
});

test('快速滚动清除过期排队项，屏外图完成不会通知其他格子', async () => {
  const thumbnails = new GridThumbnails();
  const data = gridData(60);
  const notify = jest.fn();
  thumbnails.subscribe(data[55].fileUri, notify);
  data.slice(0, 50).forEach((image) => thumbnails.ensure(image.fileUri, 100));
  thumbnails.trim(data, 50, 60);
  thumbnails.ensure(data[55].fileUri, 100);
  thumbnails.ensure(data[56].fileUri, 100);
  await act(async () => {});
  expect(mockLoad.mock.calls.map(([uri]) => uri)).toEqual(['file:///55', 'file:///56']);
  expect(notify).toHaveBeenCalledTimes(1);
});

test('数据缩短时立即移除已失效的格子，不等待下一帧的滚动窗口', async () => {
  const { props } = gridLayer(9);
  const view = await render(<HistoryGridLayer {...props} />);
  await view.rerender(<HistoryGridLayer {...props} data={props.data.slice(0, 2)} />);
  expect(hostNodes(view, 'ExpoImage')).toHaveLength(2);
  await view.unmount();
});

test('只加载越过预载边界的图片，返回原列数复用之前的引用', async () => {
  const thumbnails = new GridThumbnails();
  const data = gridData(40);
  data.slice(6, 20).forEach((record) => thumbnails.ensure(record.fileUri, 200));
  await act(async () => {});
  const previous = thumbnails.get(data[6].fileUri);
  mockLoad.mockClear();
  data.slice(12, 22).forEach((record) => thumbnails.ensure(record.fileUri, 200));
  data.slice(6, 12).forEach((record) => thumbnails.ensure(record.fileUri, 200));
  await act(async () => {});
  expect(mockLoad.mock.calls.map(([uri]) => uri)).toEqual(['file:///20', 'file:///21']);
  expect(thumbnails.get(data[6].fileUri)).toBe(previous);
  thumbnails.trim(data, 23, 26);
  expect(thumbnails.get(data[6].fileUri)).toBeUndefined();
});

test.each([
  [1080, 10800, 3600],
  [10800, 1080, 3600],
  [1080, 21600, 4096],
])(
  '360 像素的格子按 10:1 保留长图清晰度，%i × %i 仍受长边上限约束',
  async (width, height, edge) => {
    const thumbnails = new GridThumbnails();
    jest.spyOn(Image, 'getSize').mockImplementationOnce(async () => ({ width, height }));
    thumbnails.ensure('file:///screenshot', 360);
    await act(async () => {});
    expect(mockLoad).toHaveBeenCalledWith('file:///screenshot', {
      maxWidth: edge,
      maxHeight: edge,
      gifPlaybackFileLimit: 30 * 1024 * 1024,
    });
  }
);

test('屏外长图分摊预载预算，进屏先用原引用再提升清晰度，小图不重复解码', async () => {
  const pool = new GridThumbnails();
  const data = gridData(108);
  const uri = data[1].fileUri!;
  jest.spyOn(Image, 'getSize').mockImplementationOnce(async () => ({ width: 1080, height: 10800 }));
  pool.trim(data, 0, 108);
  pool.setWindow(new Set([data[0].fileUri]), false);
  pool.preload(uri, 348);
  await act(async () => {});
  const original = pool.get(uri);
  expect(mockLoad).toHaveBeenCalledWith(uri, {
    maxWidth: 1144,
    maxHeight: 1144,
    gifPlaybackFileLimit: 30 * 1024 * 1024,
  });
  pool.ensure(uri, 348);
  expect(pool.get(uri)).toBe(original);
  await act(async () => {});
  expect(mockLoad).toHaveBeenCalledWith(uri, {
    maxWidth: 3480,
    maxHeight: 3480,
    gifPlaybackFileLimit: 30 * 1024 * 1024,
  });
  expect(pool.get(uri)).not.toBe(original);
  pool.preload(uri, 348, true);
  await act(async () => {});
  expect(mockLoad).toHaveBeenCalledTimes(2);
  jest.spyOn(Image, 'getSize').mockImplementationOnce(async () => ({ width: 64, height: 64 }));
  let resolve!: (value: ReturnType<typeof mockReference>) => void;
  mockLoad.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      })
  );
  pool.preload('file:///small', 360);
  await act(async () => {});
  pool.ensure('file:///small', 360);
  await act(async () => resolve(mockReference('file:///small')));
  pool.ensure('file:///small', 480);
  await act(async () => {});
  expect(mockLoad).toHaveBeenCalledTimes(3);
});

test('预载窗口尚未确定时仍按 8 MiB 预载，进屏后才使用更大的单图预算', async () => {
  const pool = new GridThumbnails();
  const uri = 'file:///square';
  pool.preload(uri, 2048);
  await act(async () => {});
  expect(mockLoad).toHaveBeenLastCalledWith(uri, {
    maxWidth: 1448,
    maxHeight: 1448,
    gifPlaybackFileLimit: 30 * 1024 * 1024,
  });
  pool.ensure(uri, 2048);
  await act(async () => {});
  expect(mockLoad).toHaveBeenLastCalledWith(uri, {
    maxWidth: 2048,
    maxHeight: 2048,
    gifPlaybackFileLimit: 30 * 1024 * 1024,
  });
});

test.each([
  [1080, 2400, 1080, 2400],
  [1080, 30000, 1080, 4096],
  [4096, 4096, 2048, 2048],
  [4096, 4096, 4096, 3620],
])(
  '单列 %i × %i 图片按 %i 像素格宽解码，长边受 4096 像素和 50 MiB 位图预算限制',
  async (width, height, pixels, edge) => {
    const thumbnails = new GridThumbnails();
    jest.spyOn(Image, 'getSize').mockImplementationOnce(async () => ({ width, height }));
    thumbnails.ensure('file:///image', pixels);
    await act(async () => {});
    expect(mockLoad).toHaveBeenCalledWith('file:///image', {
      maxWidth: edge,
      maxHeight: edge,
      gifPlaybackFileLimit: 30 * 1024 * 1024,
    });
  }
);

test('长图按短边取解码尺寸，替换分辨率时保留旧图并丢弃过期请求', async () => {
  const data = gridData(1);
  const thumbnails = new GridThumbnails();
  jest.spyOn(Image, 'getSize').mockImplementationOnce(async () => ({ width: 500, height: 3000 }));
  thumbnails.ensure(data[0].fileUri, 100);
  await act(async () => {});
  expect(mockLoad).toHaveBeenCalledWith('file:///0', {
    maxWidth: 600,
    maxHeight: 600,
    gifPlaybackFileLimit: 30 * 1024 * 1024,
  });
  const original = thumbnails.get('file:///0');
  let resolve!: (ref: ReturnType<typeof mockReference>) => void;
  mockLoad.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      })
  );
  thumbnails.ensure(data[0].fileUri, 200);
  await act(async () => {});
  expect(thumbnails.get('file:///0')).toBe(original);
  thumbnails.ensure(data[0].fileUri, 300);
  await act(async () => {});
  const final = thumbnails.get('file:///0');
  expect(final).not.toBe(original);
  const stale = mockReference('stale');
  await act(async () => resolve(stale));
  expect(stale.release).toHaveBeenCalled();
  expect(thumbnails.get('file:///0')).toBe(final);
});

test('升级清晰度失败仍保留旧图，刷新后重试同一目标尺寸', async () => {
  const thumbnails = new GridThumbnails();
  const uri = 'file:///image';
  thumbnails.ensure(uri, 120);
  await act(async () => {});
  const original = thumbnails.get(uri);
  mockLoad.mockRejectedValueOnce(new Error('decode'));
  thumbnails.ensure(uri, 240);
  await act(async () => {});
  thumbnails.forgetFailures();
  thumbnails.ensure(uri, 240);
  expect(thumbnails.get(uri)).toBe(original);
  await act(async () => {});
  expect(thumbnails.get(uri)).not.toBe(original);
  expect(mockLoad).toHaveBeenCalledTimes(3);
});

test('复用动图时按文件独立播放，松手后不重新绑定已播放的解码对象', async () => {
  const { props, viewport, window } = gridLayer(1);
  const uri = props.data[0].fileUri!;
  const animated = { ...mockReference(uri), isAnimated: true };
  mockLoad.mockResolvedValueOnce(animated);
  const view = await render(<HistoryGridLayer {...props} />);
  const [read, apply] = jest.mocked(useAnimatedReaction).mock.lastCall!;
  const image = hostNode(view, 'ExpoImage');
  const original = image.props.source;
  expect(original).toMatchObject({
    uri,
    width: Math.ceil(PixelRatio.getPixelSizeForLayoutSize(96) / 4) * 4,
  });
  expect(image.props.cachePolicy).toBe('none');
  expect(image.props.enforceEarlyResizing).toBe(true);
  expect(animated.release).toHaveBeenCalledTimes(1);
  await act(() => image.props.onDisplay());
  const handle = mockImageHandle.mock.results[0].value;
  expect(handle.startAnimating).toHaveBeenCalledTimes(1);
  window.frozen = window.pinching = true;
  viewport.columns = 2;
  viewport.size = 150;
  await act(() => apply(read(), null));
  expect(image.props.source).toBe(original);
  window.frozen = window.pinching = false;
  viewport.nativeSize = 150;
  await act(() => apply(read(), null));
  expect(hostNode(view, 'ExpoImage')).toBe(image);
  const target = Math.ceil(PixelRatio.getPixelSizeForLayoutSize(146) / 4) * 4;
  expect(image.props.source).toEqual({ uri, width: target, height: target, scale: 1 });
  expect(mockLoad).toHaveBeenCalledTimes(1);
  expect(handle.stopAnimating).not.toHaveBeenCalled();
  await view.unmount();
  expect(handle.stopAnimating).toHaveBeenCalledTimes(1);
});

test('动图首次播放失败后刷新，沿用原记录也能重试', async () => {
  const { props } = gridLayer(1);
  const uri = props.data[0].fileUri!;
  const animated = { ...mockReference(uri), isAnimated: true };
  mockLoad.mockResolvedValueOnce(animated);
  const view = await render(<HistoryGridLayer {...props} />);
  await act(() => hostNode(view, 'ExpoImage').props.onError());
  expect(hostNodes(view, 'Icon')).toHaveLength(1);
  await view.rerender(<HistoryGridLayer {...props} refreshing />);
  expect(hostNodes(view, 'Icon')).toHaveLength(1);
  await view.rerender(<HistoryGridLayer {...props} refreshing={false} />);
  expect(hostNode(view, 'ExpoImage').props.source).toMatchObject({
    uri,
    cacheKey: expect.any(String),
  });
  await view.unmount();
});

test('动图换清晰度失败时保留已显示的帧，数据刷新再重试', async () => {
  const { props, viewport } = gridLayer(1);
  const animated = { ...mockReference(props.data[0].fileUri!), isAnimated: true };
  mockLoad.mockResolvedValueOnce(animated);
  const view = await render(<HistoryGridLayer {...props} />);
  const image = hostNode(view, 'ExpoImage');
  const initial = image.props.source;
  await act(() => image.props.onDisplay());
  const [read, apply] = jest.mocked(useAnimatedReaction).mock.lastCall!;
  viewport.nativeSize = 150;
  await act(() => apply(read(), null));
  const target = image.props.source;
  expect(target.width).toBeGreaterThan(initial.width);
  await act(() => image.props.onError());
  expect(hostNode(view, 'ExpoImage')).toBe(image);
  expect(image.props.source).toBe(target);
  await view.rerender(<HistoryGridLayer {...props} data={[...props.data]} />);
  expect(image.props.source).toMatchObject({ ...target, cacheKey: expect.any(String) });
  expect(image.props.source).not.toBe(target);
  await view.unmount();
});

test('损坏图片在预载和可见区域之间移动时等到数据刷新才重试', async () => {
  const pool = new GridThumbnails();
  const data = gridData(108);
  const uri = data[0].fileUri!;
  pool.trim(data, 0, data.length);
  mockLoad.mockRejectedValueOnce(new Error('corrupt'));
  pool.preload(uri, 360);
  await act(async () => {});
  pool.ensure(uri, 360);
  await act(async () => {});
  expect(mockLoad).toHaveBeenCalledTimes(1);
  pool.forgetFailures();
  pool.ensure(uri, 360);
  await act(async () => {});
  expect(mockLoad).toHaveBeenCalledTimes(2);
});

test.each(['image/png', 'image/webp'])('识别 %s 的动图并释放原生引用', async (mediaType) => {
  const pool = new GridThumbnails();
  const uri = 'file:///motion';
  const ref = { ...mockReference(uri), mediaType, isAnimated: true };
  mockLoad.mockResolvedValueOnce(ref);
  pool.ensure(uri, 360);
  await act(async () => {});
  expect(ref.release).toHaveBeenCalledTimes(1);
  expect(pool.get(uri)).toMatchObject({ animation: { uri, width: 360 } });
});

function mockGifPoster(uri: string) {
  return { ...mockReference(uri), mediaType: 'image/gif', isAnimated: false };
}

test.each(['ios', 'android'] as const)(
  '%s 的 GIF 文件超过 30 MiB 一个字节时只保留首帧，不创建播放器',
  async (os) => {
    const platform = jest.replaceProperty(Platform, 'OS', os);
    try {
      const { props } = gridLayer(1);
      const poster = mockGifPoster('file:///0');
      mockLoad.mockResolvedValueOnce(poster);
      mockFileSize.mockReturnValueOnce(30 * 1024 * 1024 + 1);
      const view = await render(<HistoryGridLayer {...props} />);
      expect(mockLoad).toHaveBeenCalledWith(
        poster.uri,
        expect.objectContaining({ gifPlaybackFileLimit: 30 * 1024 * 1024 })
      );
      expect(hostNodes(view, 'ExpoImage')).toHaveLength(1);
      expect(hostNode(view, 'ExpoImage').props.source).toBe(poster);
      expect(poster.release).not.toHaveBeenCalled();
      await view.unmount();
    } finally {
      platform.restore();
    }
  }
);

test('超预算 GIF 在预载与可见之间切换时复用相同采样的首帧', async () => {
  const pool = new GridThumbnails();
  const poster = mockGifPoster('file:///large.gif');
  jest.spyOn(Image, 'getSize').mockImplementationOnce(async () => ({ width: 480, height: 662 }));
  mockLoad.mockResolvedValueOnce(poster);
  mockFileSize.mockReturnValueOnce(30 * 1024 * 1024 + 1);
  pool.preload(poster.uri, 480);
  await act(async () => {});
  pool.ensure(poster.uri, 480);
  await act(async () => {});
  expect(mockLoad).toHaveBeenCalledTimes(1);
  expect(pool.get(poster.uri)).toBe(poster);
});

test('GIF 文件很小但原始画布和解码缓冲区超过单张 100 MiB 时不播放', async () => {
  const pool = new GridThumbnails();
  const poster = mockGifPoster('file:///no-extension');
  jest.spyOn(Image, 'getSize').mockImplementationOnce(async () => ({ width: 2800, height: 4000 }));
  mockLoad.mockResolvedValueOnce(poster);
  pool.ensure(poster.uri, 2800);
  await act(async () => {});
  const first = pool.get(poster.uri);
  expect(first).toBe(poster);
  if (!first || 'animation' in first) {
    throw new Error('expected poster');
  }
  expect(pool.gifs.get(first)).toBeUndefined();
});

test('包含大量局部调色板的 GIF 也要计入帧元数据', async () => {
  const { props } = gridLayer(1);
  const poster = { ...mockGifPoster('file:///0'), gifMetadataBytes: 97 * 1024 * 1024 };
  mockLoad.mockResolvedValueOnce(poster);
  const view = await render(<HistoryGridLayer {...props} />);
  expect(hostNode(view, 'ExpoImage').props.source).toBe(poster);
  await view.unmount();
});

test.each([16.7, 30])('Android 通过只读文件映射播放 %f MiB GIF，压缩文件只计一次', async (mib) => {
  const platform = jest.replaceProperty(Platform, 'OS', 'android');
  try {
    const { props } = gridLayer(1);
    jest.spyOn(Image, 'getSize').mockImplementationOnce(async () => ({ width: 480, height: 662 }));
    const poster = mockGifPoster('file:///0');
    mockLoad.mockResolvedValueOnce(poster);
    mockFileSize.mockReturnValueOnce(Math.ceil(mib * 1024 * 1024));
    const view = await render(<HistoryGridLayer {...props} />);
    const player = hostNodes(view, 'ExpoImage')[1];
    expect(player.props.source).toMatchObject({ uri: poster.uri, gridGif: true });
    await view.unmount();
  } finally {
    platform.restore();
  }
});

test('GIF 数据不完整时保留首帧，刷新后重新探测帧元数据', async () => {
  const { props } = gridLayer(1);
  const poster = { ...mockGifPoster('file:///0'), gifMetadataBytes: -1 };
  mockLoad.mockResolvedValueOnce(poster);
  const view = await render(<HistoryGridLayer {...props} />);
  expect(hostNode(view, 'ExpoImage').props.source).toBe(poster);
  mockLoad.mockResolvedValueOnce(mockGifPoster(poster.uri));
  await view.rerender(<HistoryGridLayer {...props} data={[...props.data]} />);
  expect(mockLoad.mock.lastCall?.[1]).not.toHaveProperty('reuseGifMetadata');
  expect(hostNodes(view, 'ExpoImage')[1].props.autoplay).toBe(true);
  await view.unmount();
});

test('GIF 原始尺寸读取失败时显示首帧，刷新后重试再播放', async () => {
  const { props } = gridLayer(1);
  jest.spyOn(Image, 'getSize').mockImplementationOnce(async () => {
    throw new Error('no dimensions');
  });
  const poster = mockGifPoster('file:///0');
  mockLoad.mockResolvedValueOnce(poster);
  const view = await render(<HistoryGridLayer {...props} />);
  expect(hostNode(view, 'ExpoImage').props.source).toBe(poster);
  mockLoad.mockResolvedValueOnce(mockGifPoster(poster.uri));
  await view.rerender(<HistoryGridLayer {...props} data={[...props.data]} />);
  expect(hostNodes(view, 'ExpoImage')[1].props.autoplay).toBe(true);
  await view.unmount();
});

test('Android 从预载进入可见区域时，首帧边长相同也要更新 GIF 采样', async () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'android');
  try {
    const pool = new GridThumbnails();
    const uri = 'file:///square.gif';
    jest
      .spyOn(Image, 'getSize')
      .mockImplementationOnce(async () => ({ width: 1500, height: 1500 }));
    const loadGif = async (limit?: number) => {
      mockLoad.mockResolvedValueOnce(mockGifPoster(uri));
      pool.ensure(uri, 1024, false, limit);
      await act(async () => {});
      const ref = pool.get(uri);
      if (!ref || 'animation' in ref) {
        throw new Error('expected poster');
      }
      return pool.gifs.get(ref)?.source.width;
    };
    expect(await loadGif(1024 ** 2)).toBe(750);
    expect(await loadGif()).toBe(1500);
  } finally {
    platform.restore();
  }
});

test('Android 换列后重用同一采样级别的 GIF 播放请求', async () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'android');
  try {
    const pool = new GridThumbnails();
    const uri = 'file:///large.gif';
    jest
      .spyOn(Image, 'getSize')
      .mockImplementationOnce(async () => ({ width: 4096, height: 4096 }));
    const loadGif = async (pixels: number) => {
      mockLoad.mockResolvedValueOnce(mockGifPoster(uri));
      pool.ensure(uri, pixels);
      await act(async () => {});
      const ref = pool.get(uri);
      if (!ref || 'animation' in ref) {
        throw new Error('expected poster');
      }
      return pool.gifs.get(ref);
    };
    const first = await loadGif(360);
    expect(first?.source.width).toBe(512);
    expect(await loadGif(390)).toBe(first);
    expect(mockLoad).toHaveBeenLastCalledWith(
      uri,
      expect.objectContaining({ reuseGifMetadata: true })
    );
  } finally {
    platform.restore();
  }
});

test('换列解码期间旧 GIF 播放失败时保留新首帧，刷新后重新申请播放', async () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'android');
  try {
    const pool = new GridThumbnails();
    const uri = 'file:///failure.gif';
    mockLoad.mockResolvedValueOnce(mockGifPoster(uri));
    pool.ensure(uri, 360);
    await act(async () => {});
    const first = pool.get(uri);
    const gif = first && !('animation' in first) && pool.gifs.get(first);
    if (!gif) {
      throw new Error('expected player');
    }
    mockLoad.mockImplementationOnce(async () => {
      pool.markGifFailed(gif);
      return mockGifPoster(uri);
    });
    pool.ensure(uri, 390);
    await act(async () => {});
    expect(pool.get(uri)).not.toBe(first);
    expect(pool.canHold(uri)).toBe(false);
    pool.forgetFailures();
    mockLoad.mockResolvedValueOnce(mockGifPoster(uri));
    pool.ensure(uri, 390);
    await act(async () => {});
    const next = pool.get(uri);
    const player = next && !('animation' in next) && pool.gifs.get(next);
    expect(player).toBeTruthy();
    expect(player).not.toBe(gif);
  } finally {
    platform.restore();
  }
});

test('GIF 播放失败保留底图，数据刷新后重试相同文件', async () => {
  const { props } = gridLayer(1);
  const poster = mockGifPoster('file:///0');
  mockLoad.mockResolvedValueOnce(poster);
  const view = await render(<HistoryGridLayer {...props} />);
  await act(() => hostNodes(view, 'ExpoImage')[1].props.onError());
  expect(hostNode(view, 'ExpoImage').props.source).toBe(poster);
  await view.rerender(<HistoryGridLayer {...props} playAnimations={false} />);
  await view.rerender(<HistoryGridLayer {...props} />);
  expect(hostNode(view, 'ExpoImage').props.source).toBe(poster);
  mockLoad.mockResolvedValueOnce(mockGifPoster(poster.uri));
  await view.rerender(<HistoryGridLayer {...props} data={[...props.data]} />);
  expect(hostNodes(view, 'ExpoImage')[1].props.autoplay).toBe(true);
  await view.unmount();
});

test('网格共享 200 MiB GIF 预算，离屏或播放失败后让出额度，后台仅保留首帧', async () => {
  const { props, viewport, window } = gridLayer(9);
  const platform = jest.replaceProperty(Platform, 'OS', 'ios');
  try {
    for (const item of props.data) {
      mockLoad.mockResolvedValueOnce(mockGifPoster(item.fileUri!));
      mockFileSize.mockReturnValueOnce(30 * 1024 * 1024);
    }
    const view = await render(<HistoryGridLayer {...props} />);
    const players = () => hostNodes(view, 'ExpoImage').filter((node) => node.props.autoplay);
    expect(players()).toHaveLength(5);
    const first = players()[0];
    await act(() => first.props.onError());
    expect(players()).toHaveLength(5);
    expect(players()).not.toContain(first);
    const [read, apply] = jest.mocked(useAnimatedReaction).mock.lastCall!;
    window.offset = viewport.offset = 100;
    await act(() => apply(read(), null));
    expect(players()).toHaveLength(5);
    for (const player of players()) {
      expect(Number(player.props.source.uri.slice(8))).toBeGreaterThanOrEqual(3);
    }
    await view.rerender(<HistoryGridLayer {...props} playAnimations={false} />);
    expect(players()).toHaveLength(0);
    await view.rerender(<HistoryGridLayer {...props} />);
    expect(players()).toHaveLength(5);
    await view.unmount();
  } finally {
    platform.restore();
  }
});

test.each([
  { platform: 'Android', mediaType: undefined, preload: 800, visible: 3200 },
  { platform: 'iOS', mediaType: 'image/gif', preload: 1448, visible: 2048 },
])(
  '$platform 动图播放器进屏后才从预载预算升级到可见预算',
  async ({ mediaType, preload, visible }) => {
    const pool = new GridThumbnails();
    const uri = 'file:///large.gif';
    jest
      .spyOn(Image, 'getSize')
      .mockImplementationOnce(async () => ({ width: 3200, height: 3200 }));
    const animated = { ...mockReference(uri), mediaType, isAnimated: true };
    mockLoad.mockResolvedValueOnce(animated);
    pool.preload(uri, 2048, true);
    await act(async () => {});
    expect(pool.get(uri)).toMatchObject({ animation: { width: preload, height: preload } });
    pool.ensure(uri, 2048);
    expect(pool.get(uri)).toMatchObject({ animation: { width: visible, height: visible } });
    pool.preload(uri, 2048);
    expect(pool.get(uri)).toMatchObject({ animation: { width: preload, height: preload } });
    expect(mockLoad).toHaveBeenCalledTimes(1);
  }
);

test('动图首次加载和放大都按二次幂采样限制单帧大小', async () => {
  const pool = new GridThumbnails();
  const uri = 'file:///large.gif';
  const animated = { ...mockReference(uri), isAnimated: true };
  jest.spyOn(Image, 'getSize').mockImplementationOnce(async () => ({ width: 4096, height: 4096 }));
  mockLoad.mockResolvedValueOnce(animated);
  pool.ensure(uri, 4096);
  await act(async () => {});
  expect(pool.get(uri)).toMatchObject({ animation: { width: 2048, height: 2048 } });
  pool.ensure(uri, 360);
  const current = pool.get(uri);
  expect(current).toMatchObject({ animation: { width: 512, height: 512 } });
  pool.ensure(uri, 390);
  expect(pool.get(uri)).toBe(current);
  pool.ensure(uri, 4096);
  expect(pool.get(uri)).toMatchObject({ animation: { width: 2048, height: 2048 } });
});

test('尺寸探测失败时，播放器不会放大超过原生探测得到的首帧', async () => {
  const pool = new GridThumbnails();
  const uri = 'file:///unknown.gif';
  jest.spyOn(Image, 'getSize').mockImplementationOnce(async () => {
    throw new Error('missing metadata');
  });
  const animated = { ...mockReference(uri), isAnimated: true, width: 1000, height: 1000 };
  mockLoad.mockResolvedValueOnce(animated);
  pool.ensure(uri, 1080);
  await act(async () => {});
  const current = pool.get(uri);
  expect(current).toMatchObject({ animation: { width: 1000, height: 1000 } });
  pool.ensure(uri, 2000);
  expect(pool.get(uri)).toBe(current);
});

test('捏合中已加载动图保持原尺寸，缓存外新动图按缩小后的格宽加载', async () => {
  const pool = new GridThumbnails();
  const [existing, added] = gridData(2);
  for (const entry of [existing, added]) {
    const animated = { ...mockReference(entry.fileUri), isAnimated: true };
    mockLoad.mockResolvedValueOnce(animated);
  }
  pool.ensure(existing.fileUri, 1000);
  await act(async () => {});
  pool.ensure(existing.fileUri, 200, true);
  pool.ensure(added.fileUri, 200, true);
  await act(async () => {});
  expect(pool.get(existing.fileUri)).toMatchObject({ animation: { width: 1000 } });
  expect(pool.get(added.fileUri)).toMatchObject({ animation: { width: 200 } });
  pool.ensure(existing.fileUri, 200);
  expect(pool.get(existing.fileUri)).toMatchObject({ animation: { width: 200 } });
  expect(mockLoad).toHaveBeenCalledTimes(2);
});

test('同次捏合移出屏幕的格子暂停并保留，反向时直接复用，吸附后释放', async () => {
  const { props, viewport, window } = gridLayer(30);
  viewport.columns = 5;
  viewport.size = viewport.nativeSize = 60;
  const view = await render(<HistoryGridLayer {...props} />);
  const [read, apply] = jest.mocked(useAnimatedReaction).mock.lastCall!;
  const update = async (columns: number) => {
    viewport.columns = columns;
    viewport.size = 300 / columns;
    await act(() => apply(read(), null));
  };
  const edge = hostNodes(view, 'ExpoImage')[19];
  const handle = mockImageHandle.mock.results[19].value;
  await act(() => edge.props.onDisplay());
  window.pinching = window.frozen = true;
  await update(2);
  expect(hostNodes(view, 'ExpoImage').includes(edge)).toBe(true);
  expect(handle.stopAnimating).toHaveBeenCalledTimes(1);
  await update(5);
  expect(hostNodes(view, 'ExpoImage')[19]).toBe(edge);
  expect(handle.startAnimating).toHaveBeenCalledTimes(2);
  await update(2);
  window.pinching = window.frozen = false;
  viewport.nativeSize = 150;
  await update(2);
  expect(hostNodes(view, 'ExpoImage')).toHaveLength(6);
  await view.unmount();
});

test('静态缩略图不发送播放命令', async () => {
  mockLoad.mockImplementationOnce(async (uri) => ({ ...mockReference(uri), isAnimated: false }));
  const { props } = gridLayer(1);
  const view = await render(<HistoryGridLayer {...props} />);
  const handle = mockImageHandle.mock.results[0].value;
  await act(() => hostNode(view, 'ExpoImage').props.onDisplay());
  await view.unmount();
  expect(handle.startAnimating).not.toHaveBeenCalled();
  expect(handle.stopAnimating).not.toHaveBeenCalled();
});

test('列表中段从一列缩到两列，起手先复用缓存准备焦点行右边的图片', async () => {
  const { props, viewport, window } = gridLayer(40);
  viewport.columns = 1;
  viewport.size = viewport.nativeSize = 300;
  window.offset = viewport.offset = 3000;
  window.height = window.lead = 600;
  viewport.pivot = 10;
  viewport.pivotY = 3000;
  jest.useFakeTimers();
  const view = await render(<HistoryGridLayer {...props} />);
  try {
    const [read, apply] = jest.mocked(useAnimatedReaction).mock.lastCall!;
    await act(() => jest.runAllTimersAsync());
    mockLoad.mockClear();
    window.pinching = window.frozen = true;
    await act(() => apply(read(), null));
    const prepared = gridPictures(view)[3][0];
    expect(prepared.props.source.uri).toBe('file:///11');
    expect(mockLoad).not.toHaveBeenCalled();
    viewport.columns = 2;
    viewport.size = 150;
    viewport.pivotY = window.offset = viewport.offset = 750;
    viewport.deferSwap = true;
    await act(() => apply(read(), null));
    expect(gridPictures(view)[3][0]).toBe(prepared);
  } finally {
    await view.unmount();
    jest.useRealTimers();
  }
});

test('双指刚按下时不为尚未露出的右侧格子重复创建动图播放器', async () => {
  const { props, viewport, window } = gridLayer(2);
  viewport.columns = 1;
  viewport.size = viewport.nativeSize = 300;
  window.height = 600;
  mockLoad.mockImplementationOnce(async (uri) => mockReference(uri));
  const animated = { ...mockReference('file:///1'), isAnimated: true };
  mockLoad.mockResolvedValueOnce(animated);
  const view = await render(<HistoryGridLayer {...props} />);
  const [read, apply] = jest.mocked(useAnimatedReaction).mock.lastCall!;
  const initial = hostNodes(view, 'ExpoImage');
  expect(initial).toHaveLength(2);
  window.pinching = window.frozen = true;
  await act(() => apply(read(), null));
  expect(hostNodes(view, 'ExpoImage')).toHaveLength(2);
  expect(hostNodes(view, 'ExpoImage')[1]).toBe(initial[1]);
  viewport.trailing = true;
  await act(() => apply(read(), null));
  expect(hostNodes(view, 'ExpoImage')[1].props.source.uri).toBe('file:///1');
  expect(hostNodes(view, 'ExpoImage')).toHaveLength(3);
  await view.unmount();
});

test('动图密集时只给可见行和上下相邻行创建播放器，远行仍预载缩略图', async () => {
  const { props, viewport, window } = gridLayer(18);
  for (const record of props.data) {
    const animated = { ...mockReference(record.fileUri!), isAnimated: true };
    mockLoad.mockResolvedValueOnce(animated);
  }
  const view = await render(<HistoryGridLayer {...props} />);
  const [read, apply] = jest.mocked(useAnimatedReaction).mock.lastCall!;
  expect(hostNodes(view, 'ExpoImage')).toHaveLength(9);
  expect(props.thumbnails.get('file:///11')).toHaveProperty('animation');
  window.offset = viewport.offset = 200;
  await act(() => apply(read(), null));
  const images = hostNodes(view, 'ExpoImage');
  expect(images).toHaveLength(12);
  expect(images[0].props.source.uri).toBe('file:///3');
  expect(images[11].props.source.uri).toBe('file:///14');
  await view.unmount();
});

test('前方两屏复用解码缓存，最近一屏已经挂好图片，滚过一整屏不重建', async () => {
  const { props, viewport, window } = gridLayer(60);
  jest.useFakeTimers();
  const view = await render(<HistoryGridLayer {...props} />);
  try {
    const [read, apply] = jest.mocked(useAnimatedReaction).mock.lastCall!;
    await act(() => jest.runAllTimersAsync());
    const before = hostNodes(view, 'ExpoImage');
    expect(before).toHaveLength(12);
    expect(mockLoad).toHaveBeenCalledTimes(18);
    const prepared = before.slice(6);
    const cached = props.thumbnails.get('file:///14');
    expect(cached).toBeTruthy();
    mockLoad.mockClear();
    window.offset = viewport.offset = 200;
    await act(() => apply(read(), null));
    const after = hostNodes(view, 'ExpoImage');
    expect(after).toHaveLength(18);
    prepared.forEach((image, index) => expect(after[index + 6]).toBe(image));
    expect(after[14].props.source).toBe(cached);
    expect(mockLoad.mock.calls.every(([uri]) => Number(uri.slice(8)) >= 18)).toBe(true);
    window.offset = viewport.offset = 0;
    await act(() => apply(read(), null));
    expect(hostNodes(view, 'ExpoImage')[0]).toBe(before[0]);
  } finally {
    await view.unmount();
    jest.useRealTimers();
  }
});

test('屏外预载不播放，同一个格子切换引用后按可见性暂停与恢复', async () => {
  const { props, window, viewport } = gridLayer(9);
  const view = await render(<HistoryGridLayer {...props} />);
  const [read, apply] = jest.mocked(useAnimatedReaction).mock.lastCall!;
  const handle = (index: number) => mockImageHandle.mock.results[index].value;
  const images = hostNodes(view, 'ExpoImage');
  await act(() => images.forEach((image) => image.props.onDisplay()));
  expect(handle(0).startAnimating).toHaveBeenCalledTimes(1);
  expect(handle(6).startAnimating).not.toHaveBeenCalled();
  window.offset = viewport.offset = 100;
  await act(() => apply(read(), null));
  expect(handle(0).stopAnimating).toHaveBeenCalledTimes(1);
  expect(handle(6).startAnimating).toHaveBeenCalledTimes(1);
  await view.rerender(<HistoryGridLayer {...props} playAnimations={false} />);
  expect(handle(6).stopAnimating).toHaveBeenCalledTimes(2);
  await view.unmount();
});

test('解码失败时显示占位图，其他图片独立显示', async () => {
  mockLoad.mockRejectedValueOnce(new Error('decode'));
  const { props } = gridLayer(2);
  const view = await render(<HistoryGridLayer {...props} />);
  expect(hostNodes(view, 'Icon')).toHaveLength(1);
  expect(hostNode(view, 'ExpoImage').props.source.uri).toBe('file:///1');
  await view.rerender(<HistoryGridLayer {...props} data={[...props.data]} />);
  expect(hostNodes(view, 'ExpoImage')).toHaveLength(2);
  expect(mockLoad).toHaveBeenCalledTimes(3);
  await view.unmount();
});

test('图片分类保持焦点时退后台暂停，后台加载完成的动图只在回到前台后启动', async () => {
  AppState.currentState = 'active';
  const controls = [mockAnimation(), mockAnimation()];
  const listener = jest.mocked(AppState.addEventListener);
  listener.mockClear();
  let next = 0;
  mockImageHandle.mockImplementation(() => controls[next++]);
  const view = await render(
    <HistoryImageGrid
      data={[item, { ...item, profileHash: 'second' }]}
      initialColumns={3}
      playAnimations
      refreshing={false}
      renderItem={({ item: entry, transitionOnly }) =>
        transitionOnly && <HistoryImage item={entry} />
      }
      ListEmptyComponent={() => null}
      onColumnsChange={jest.fn()}
      onPressItem={jest.fn()}
      onLongPressItem={jest.fn()}
    />
  );
  const change = async (state: 'active' | 'background') => {
    AppState.currentState = state;
    await act(() => listener.mock.calls.find(([event]) => event === 'change')?.[1](state));
  };
  const display = async (index: number) => {
    const image = hostNodes(view, 'ExpoImage')[index];
    await act(() => image.props.onDisplay());
  };
  try {
    await display(0);
    await change('background');
    expect(controls[0].stopAnimating).toHaveBeenCalledTimes(1);
    await display(1);
    expect(controls[1].startAnimating).not.toHaveBeenCalled();
    expect(controls[1].stopAnimating).toHaveBeenCalledTimes(1);
    await change('active');
    expect(controls[0].startAnimating).toHaveBeenCalledTimes(2);
    expect(controls[1].startAnimating).toHaveBeenCalledTimes(1);
  } finally {
    AppState.currentState = 'active';
    await view.unmount();
  }
});

test('滚动窗口移动时只渲染新进入窗口的图片', async () => {
  const records = ['first', 'second', 'third'].map((profileHash) => ({ ...item, profileHash }));
  const renderItem = jest.fn(() => null);
  const layout = {
    value: {
      size: 100,
      columns: 3,
      shiftY: 0,
    },
  } as React.ComponentProps<typeof GridCell>['layout'];
  const window = (start: number) => (
    <>
      {records.slice(start, start + 2).map((record, i) => (
        <GridCell
          visual
          key={record.profileHash}
          layout={layout}
          index={start + i}
          item={record}
          renderItem={renderItem}
        />
      ))}
    </>
  );
  const view = await render(window(0));
  renderItem.mockClear();
  await view.rerender(window(1));
  expect(renderItem.mock.calls).toEqual([[{ item: records[2], transitionOnly: true }]]);
  await view.unmount();
});

test('第一指已经移动仍可加入第二指，第三指松开继续缩放，最后一指重新起算拖动', () => {
  const first = { id: 2, x: 20, y: 30 };
  const moved = { ...first, y: 80 };
  const second = { id: 7, x: 100, y: 80 };
  const third = { id: 9, x: 120, y: 80 };
  expect(gridTouchSample([moved])).toMatchObject({ kind: 'single', x: 20, y: 80 });
  expect(gridTouchSample([second, moved])).toMatchObject({ kind: 'pinch', distance: 80 });
  expect(gridTouchSample([moved, second, third], [second])).toMatchObject({
    kind: 'pinch',
    distance: 100,
  });
  expect(gridTouchSample([moved, third], [moved])).toMatchObject({ kind: 'single', x: 120, y: 80 });
  expect(gridTouchSample([third], [third])).toEqual({ kind: 'idle' });
});

// 控制器驱动状态变化。多指触点直接交给 Hook 的触摸回调。
type Point = Partial<GestureTouchEvent['allTouches'][number]>;
function touches(gesture: ManualGesture | PanGesture | TapGesture | LongPressGesture) {
  const event = (allTouches: Point[], changedTouches: Point[], state: State = State.BEGAN) =>
    ({
      handlerTag: gesture.handlerTag,
      allTouches,
      changedTouches,
      state,
      numberOfTouches: allTouches.length,
    }) as GestureTouchEvent;
  const { config } = gesture;
  return {
    down: (points: Point[]) => config.onTouchesDown!(event(points, points.slice(-1))),
    move: (points: Point[], state: State = State.BEGAN) =>
      config.onTouchesMove!(event(points, points, state)),
    up: (points: Point[], lifted: Point[]) => config.onTouchesUp!(event(points, lifted)),
    cancel: (points: Point[]) => config.onTouchesCancel!(event(points, points)),
  };
}

test('首次横拖可以中途改为缩放，第三指抬起后仍屏蔽分类，剩余一指可继续纵拖', async () => {
  const actions = {
    beginPinch: jest.fn(),
    movePinch: jest.fn(),
    endPinch: jest.fn(),
    blockPageSwipe: jest.fn(),
    scrollBy: jest.fn(),
    remainingHold: jest.fn(),
    armRemainingHold: jest.fn(),
  };
  const { result } = await renderHook(() => useHistoryGridTouch(actions));
  const controller = result.current;
  const { touch, native, refresh, scrollEnabled } = controller;
  const input = touches(touch);
  expect(native.config.enabled).toBe(scrollEnabled);
  expect(refresh.config.enabled).toBe(scrollEnabled);
  expect(refresh.config.block).toBe(native);
  expect(touch.config.simultaneousWith).toEqual([native, refresh]);
  const point = (id: number, x: number, y = 80) => ({ id, x, y, absoluteX: x, absoluteY: y });
  const a = point(0, 95),
    b = point(1, 170),
    c = point(2, 200);
  input.down([point(0, 10)]);
  input.move([a]);
  expect(scrollEnabled.value).toBe(false);
  input.down([a, b]);
  input.down([a, b, c]);
  input.up([a, b, c], [c]);
  input.move([a, point(1, 140)]);
  expect(GestureStateManager.activate).toHaveBeenCalledTimes(1);
  expect(GestureStateManager.activate).toHaveBeenCalledWith(touch.handlerTag);
  expect(actions.movePinch).toHaveBeenLastCalledWith(45);
  expect(actions.endPinch).not.toHaveBeenCalled();
  expect(actions.scrollBy).not.toHaveBeenCalled();
  input.up([a, b], [b]);
  expect(actions.endPinch).toHaveBeenCalledTimes(1);
  input.move([point(0, 95, 48)]);
  expect(actions.scrollBy).toHaveBeenCalledWith(32);
  expect(scrollEnabled.value).toBe(false);
  input.up([a], [a]);
  expect(scrollEnabled.value).toBe(true);
  input.down([a]);
  input.down([a, b]);
  input.cancel([a, b]);
  expect(scrollEnabled.value).toBe(true);
  expect(actions.endPinch).toHaveBeenCalledTimes(2);
  expect(GestureStateManager.deactivate).toHaveBeenCalledWith(touch.handlerTag);
  input.down([a]);
  input.move([point(0, 170)]);
  input.cancel([point(0, 170)]);
  input.down([point(0, 10)]);
  input.move([point(0, 48)]);
  const release = point(0, 55);
  input.up([release], [release]);
  expect(scrollEnabled.value).toBe(true);
  input.down([a]);
  controller.consumeHold();
  expect(actions.blockPageSwipe).toHaveBeenCalled();
  input.move([point(0, 170)]);
  input.up([point(0, 170)], [point(0, 170)]);
});

test('图片分类把长按和点按绑定到同一视口，长按选中图片后不触发翻页或预览', async () => {
  const select = jest.fn();
  const preview = jest.fn();
  const changePage = jest.fn();
  const view = await render(
    <HistoryCategoryPager
      navigationState={{ index: 0, routes: [{ key: 'Image' }, { key: 'File' }] }}
      initialWidth={320}
      nativePaging={false}
      onIndexChange={changePage}
      renderScene={({ route }) =>
        route.key === 'Image' ? (
          <HistoryImageGrid
            data={[item]}
            initialColumns={3}
            playAnimations
            refreshing={false}
            renderItem={() => null}
            ListEmptyComponent={() => null}
            onColumnsChange={jest.fn()}
            onPressItem={preview}
            onLongPressItem={select}
          />
        ) : null
      }
    />
  );
  const composition = hostNode(view, 'GestureDetector').props.gesture;
  expect(composition.type).toBe('SimultaneousGesture');
  const [pan, manual, press] = composition.gestures;
  const native = hostNode(view, 'InterceptingGestureDetector').props.gesture;
  expect(native.config.simultaneousWith).toBe(pan);
  expect(manual.config.simultaneousWith).toContain(native);
  expect(press.type).toBe('ExclusiveGesture');
  const [hold, tap] = press.gestures as [LongPressGesture, TapGesture];
  expect(hold.type).toBe('LongPressGestureHandler');
  expect(tap.type).toBe('TapGestureHandler');
  const point = { id: 0, x: 30, y: 30, absoluteX: 130, absoluteY: 100 };
  touches(pan).down([point]);
  touches(hold).down([point]);
  expect(GestureStateManager.fail).not.toHaveBeenCalled();
  const longPress = createGestureController(hold);
  longPress.begin();
  longPress.activate();
  touches(pan).move([{ ...point, absoluteX: 40 }]);
  longPress.end();
  expect(GestureStateManager.activate).not.toHaveBeenCalled();
  expect(select).toHaveBeenCalledWith(item);
  expect(preview).not.toHaveBeenCalled();
  expect(changePage).not.toHaveBeenCalled();

  const single = createGestureController(tap);
  touches(tap).down([point, { ...point, id: 1 }]);
  expect(GestureStateManager.fail).toHaveBeenCalledWith(tap.handlerTag);
  touches(tap).down([point]);
  single.begin();
  single.activate();
  single.cancel();
  expect(preview).not.toHaveBeenCalled();
  touches(tap).down([point]);
  single.begin();
  single.activate();
  single.end();
  expect(preview).toHaveBeenCalledWith(item, true);
  expect(select).toHaveBeenCalledTimes(1);
  await view.unmount();
});

test('原生滚动偏移跨帧生效时只移动命中区域，不会带走整个图片层', async () => {
  const activeListRef = React.createRef<HistoryGridScrollRef>();
  const view = await render(
    <HistoryImageGrid
      activeListRef={activeListRef}
      data={[item]}
      initialColumns={3}
      playAnimations
      refreshing={false}
      renderItem={({ transitionOnly }) => (
        <View testID={transitionOnly ? 'thumbnail' : 'hit-target'} />
      )}
      ListEmptyComponent={() => null}
      onColumnsChange={jest.fn()}
      onPressItem={jest.fn()}
      onLongPressItem={jest.fn()}
    />
  );
  const content = hostNode(view, 'NativeGridScroll');
  expect(view.getAllByTestId('thumbnail', { includeHiddenElements: true })).toHaveLength(1);
  expect(within(content).queryByTestId('thumbnail', { includeHiddenElements: true })).toBeNull();
  expect(within(content).getByTestId('hit-target')).toBeOnTheScreen();
  activeListRef.current!.scrollToOffset({ offset: 120, animated: true });
  expect(mockScrollTo).toHaveBeenCalledWith({ y: 120, animated: true });
  await view.unmount();
});

test('Android 启用下拉刷新时，位置更新直接绑定到内层滚动容器', async () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'android');
  let view!: RenderResult;
  try {
    view = await render(
      <HistoryImageGrid
        data={[item]}
        initialColumns={3}
        playAnimations
        refreshing={false}
        renderItem={() => null}
        ListEmptyComponent={() => null}
        onRefresh={jest.fn()}
        onColumnsChange={jest.fn()}
        onPressItem={jest.fn()}
        onLongPressItem={jest.fn()}
      />
    );
    const scroll = hostNode(view, 'NativeGridScroll');
    expect(scroll.parent?.type).toBe('RefreshControl');
    const refresh = hostNode(view, 'VirtualGestureDetector');
    const native = hostNode(view, 'InterceptingGestureDetector');
    expect(scroll.parent?.parent).toBe(refresh);
    expect(refresh.props.gesture.config.block).toBe(native.props.gesture);
    expect(scroll.props.refreshControl).toBeUndefined();
    const [offset, scrollProps] = scroll.props.animatedProps;
    const refreshProps = scroll.parent!.props.animatedProps;
    expect(offset.contentOffset).toEqual({ x: 0, y: 0 });
    const { touch } = jest.mocked(useHistoryGridTouch).mock.results.at(-1)!.value;
    const input = touches(touch);
    const start = { id: 0, x: 25, y: 20 };
    const moved = { ...start, x: 65 };
    input.down([start]);
    input.move([moved]);
    expect(scrollProps.scrollEnabled).toBe(false);
    expect(refreshProps.enabled).toBe(false);
    input.up([moved], [moved]);
    expect(scrollProps.scrollEnabled).toBe(true);
    expect(refreshProps.enabled).toBe(true);
  } finally {
    if (view) {
      await view.unmount();
    }
    platform.restore();
  }
});

test('两指同向上下移动只传递指距，松开一指后重新判定纵拖', async () => {
  const actions = {
    beginPinch: jest.fn(),
    movePinch: jest.fn(),
    endPinch: jest.fn(),
    blockPageSwipe: jest.fn(),
    scrollBy: jest.fn(),
    remainingHold: jest.fn(),
    armRemainingHold: () => -1,
  };
  const { result } = await renderHook(() => useHistoryGridTouch(actions));
  const { touch, scrollEnabled } = result.current;
  const input = touches(touch);
  const pts = (y: number, x = 100) => [
    { id: 0, x: 20, y },
    { id: 1, x, y },
  ];
  input.down(pts(200));
  input.move(pts(450));
  input.move(pts(90));
  input.move(pts(500, 140));
  expect(actions.beginPinch).toHaveBeenCalledTimes(1);
  expect(actions.beginPinch).toHaveBeenCalledWith(60, 200, 80);
  expect(actions.movePinch.mock.calls).toEqual([[80], [80], [120]]);
  expect(actions.scrollBy).not.toHaveBeenCalled();
  input.up(pts(500, 140), [pts(500, 140)[1]]);
  input.move([pts(465)[0]]);
  expect(actions.scrollBy).toHaveBeenCalledWith(35);
  expect(scrollEnabled.value).toBe(false);
  const manual = createGestureController(touch);
  manual.begin();
  manual.activate();
  manual.cancel();
  expect(scrollEnabled.value).toBe(true);
  input.down([pts(200)[0]]);
  input.up([pts(200)[0]], [pts(200)[0]]);
  expect(GestureStateManager.fail).toHaveBeenCalledWith(touch.handlerTag);
});

test('iOS 网格在底栏上方露出末行后，原列数松手仍停留在末行', async () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'ios');
  const animationFrame = jest.spyOn(global, 'requestAnimationFrame').mockImplementation(() => 1);
  const records = Array.from({ length: 30 }, (_, i) => ({ ...item, profileHash: String(i) }));
  let view!: RenderResult;
  try {
    view = await render(
      <HistoryImageGrid
        data={records}
        initialColumns={3}
        contentInsetAdjustmentBehavior="automatic"
        playAnimations
        refreshing={false}
        renderItem={() => null}
        ListEmptyComponent={() => null}
        onColumnsChange={jest.fn()}
        onPressItem={jest.fn()}
        onLongPressItem={jest.fn()}
      />
    );
    const scroll = hostNode(view, 'NativeGridScroll');
    const frame = view.root!;
    frame.props.onLayout({ nativeEvent: { layout: { width: 300, height: 500 } } });
    scroll.props.onContentSizeChange(300, 1000);
    const safeArea = hostNode(view, 'NativeSafeArea');
    expect(StyleSheet.flatten(safeArea.props.style)).toMatchObject(StyleSheet.absoluteFill);
    safeArea.props.onLayout({ nativeEvent: { layout: { height: 420 } } });
    const actions = jest.mocked(useHistoryGridTouch).mock.lastCall![0];
    scroll.props.onScroll({ contentOffset: { y: 580 } });
    await act(() => {
      actions.beginPinch(60, 180, 100);
      actions.endPinch();
    });
    const finish = jest.mocked(withTiming).mock.lastCall![2]!;
    await act(() => finish(true));
    expect(scroll.props.animatedProps[0].contentOffset.y).toBe(580);
  } finally {
    animationFrame.mockRestore();
    await view?.unmount();
    platform.restore();
  }
});

test('捏合期间点击区域保留原尺寸，吸附完成再按新列数更新', async () => {
  jest.mocked(useAnimatedReaction).mockClear();
  const view = await render(
    <HistoryImageGrid
      data={gridData(10)}
      initialColumns={3}
      playAnimations
      refreshing={false}
      renderItem={({ transitionOnly }) => (transitionOnly ? null : <View testID="touch-frame" />)}
      ListEmptyComponent={() => null}
      onColumnsChange={jest.fn()}
      onPressItem={jest.fn()}
      onLongPressItem={jest.fn()}
    />
  );
  const node = view.getAllByTestId('touch-frame')[1].parent!;
  const hook = jest.mocked(useAnimatedStyle);
  const call = hook.mock.results.findIndex((result) => node.props.style.includes(result.value));
  const hit = () => hook.mock.calls[call][0]() as { width: number; left: number };
  const start = hit();
  const actions = jest.mocked(useHistoryGridTouch).mock.lastCall![0];
  const reactions = [...jest.mocked(useAnimatedReaction).mock.calls];
  const update = () => reactions.forEach(([read, apply]) => apply(read(), null));
  const frame = jest.spyOn(global, 'requestAnimationFrame').mockImplementation(() => 1);
  try {
    await act(() => {
      actions.beginPinch(60, 180, 100);
      actions.movePinch(24);
      frame.mock.lastCall![0](16);
      update();
    });
    expect(hit()).toEqual(start);
    await act(() => actions.endPinch());
    const finish = jest.mocked(withTiming).mock.lastCall![2]!;
    await act(update);
    expect(hit()).toEqual(start);
    await act(() => finish(true));
    await act(update);
    expect(hit().width).toBeCloseTo((start.width * 3) / 5);
    expect(hit().left).toBeCloseTo(hit().width);
  } finally {
    frame.mockRestore();
    await view.unmount();
  }
});

test.each([25000, 1000])(
  '双指移动和吸附期间不驱动原生滚动，内容高度从 %i 就绪后只对齐一次',
  async (initialHeight) => {
    const records = Array.from({ length: 96 }, (_, index) => ({
      ...item,
      profileHash: String(index),
    }));
    jest.mocked(useAnimatedReaction).mockClear();
    jest.mocked(scrollTo).mockClear();
    const view = await render(
      <HistoryImageGrid
        data={records}
        initialColumns={3}
        playAnimations
        refreshing={false}
        renderItem={() => null}
        ListEmptyComponent={() => null}
        onColumnsChange={jest.fn()}
        onPressItem={jest.fn()}
        onLongPressItem={jest.fn()}
      />
    );
    const scroll = hostNode(view, 'NativeGridScroll');
    scroll.props.onContentSizeChange(750, initialHeight);
    scroll.props.onScroll({ contentOffset: { y: 900 } });
    const actions = jest.mocked(useHistoryGridTouch).mock.lastCall![0];
    const reactions = [...jest.mocked(useAnimatedReaction).mock.calls];
    const update = () => reactions.forEach(([read, apply]) => apply(read(), null));
    const frame = jest.spyOn(global, 'requestAnimationFrame').mockImplementation(() => 1);
    try {
      await act(() => {
        actions.beginPinch(60, 180, 100);
        actions.movePinch(162);
        const follow = frame.mock.lastCall![0];
        follow(16);
        update();
      });
      expect(scrollTo).not.toHaveBeenCalled();
      await act(() => actions.endPinch());
      const finish = jest.mocked(withTiming).mock.lastCall![2]!;
      await act(update);
      expect(scrollTo).not.toHaveBeenCalled();
      expect(scroll.props.animatedProps[0].contentOffset.y).toBe(900);
      await act(() => finish(true));
      if (initialHeight === 1000) {
        expect(scroll.props.animatedProps[0].contentOffset.y).toBe(900);
        scroll.props.onContentSizeChange(750, 1100);
        expect(scroll.props.animatedProps[0].contentOffset.y).toBe(900);
        // 内容高度足够时，同一次 UI 回调内完成交接，无需再等下一帧的派生样式。
        scroll.props.onContentSizeChange(750, 25000);
      }
      const aligned = scroll.props.animatedProps[0].contentOffset.y;
      expect(aligned).toBeGreaterThan(900);
      scroll.props.onContentSizeChange(750, 25010);
      await act(update);
      expect(scroll.props.animatedProps[0].contentOffset.y).toBe(aligned);
      expect(scrollTo).not.toHaveBeenCalled();
    } finally {
      frame.mockRestore();
      await view.unmount();
    }
  }
);

test.each([
  [125, 3],
  [84, 3],
  [132, 3],
  [145, 2],
  [24, 5],
  [75, 4],
])('起始三列、双指间距从 100 变到 %i 时松手吸附到 %i 列', async (distance, columns) => {
  const view = await render(
    <HistoryImageGrid
      data={[item]}
      initialColumns={3}
      playAnimations
      refreshing={false}
      renderItem={() => null}
      ListEmptyComponent={() => null}
      onColumnsChange={jest.fn()}
      onPressItem={jest.fn()}
      onLongPressItem={jest.fn()}
    />
  );
  const actions = jest.mocked(useHistoryGridTouch).mock.lastCall![0];
  const frame = jest.spyOn(global, 'requestAnimationFrame').mockImplementation(() => 1);
  try {
    await act(() => {
      actions.beginPinch(60, 180, 100);
      actions.movePinch(distance);
      actions.endPinch();
    });
    expect(jest.mocked(withTiming).mock.lastCall![0]).toBe(columns);
  } finally {
    frame.mockRestore();
    await view.unmount();
  }
});

test('连续缩放只更新变换和圆角补偿，松手替换解码尺寸时布局保持不变', async () => {
  const viewport = {
    value: {
      offset: 0,
      columns: 3,
      nativeSize: 100,
      size: 100,
      pivot: 0,
      pivotY: 0,
      correction: 0,
    },
  };
  const viewWindow = { value: { width: 300, offset: 0, height: 300, lead: 0 } };
  const props = {
    thumbnails: new GridThumbnails(),
    refreshing: false,
    data: [item],
    renderItem: () => null,
    viewport,
    viewWindow,
    width: 300,
  } as unknown as React.ComponentProps<typeof HistoryGridLayer>;
  const view = await render(<HistoryGridLayer {...props} />);
  const plane = hostNodes(view, 'AnimatedThumbnail')[0];
  const cell = hostNodes(view, 'AnimatedThumbnail')[1];
  viewWindow.value.offset = 300;
  viewport.value.size = 90;
  await view.rerender(<HistoryGridLayer {...props} />);
  const fixed = StyleSheet.flatten(cell.props.style);
  expect(fixed.transform[2].scale * fixed.width).toBeCloseTo(96);
  viewWindow.value.width = 270;
  await view.rerender(<HistoryGridLayer {...props} />);
  expect(hostNodes(view, 'AnimatedThumbnail')[1]).toBe(cell);
  const resized = StyleSheet.flatten(cell.props.style);
  expect(resized).toMatchObject({ width: fixed.width, height: fixed.height, left: 0, top: 0 });
  expect(resized.transform[2].scale * fixed.width).toBeCloseTo(86);
  expect(resized.borderRadius * resized.transform[2].scale).toBeCloseTo(4);
  expect(StyleSheet.flatten(plane.props.style).transform).toEqual([{ translateY: -300 }]);
  const before = StyleSheet.flatten(cell.props.style);
  const [read, apply] = jest.mocked(useAnimatedReaction).mock.lastCall!;
  viewport.value.nativeSize = 90;
  await act(() => apply(read(), null));
  expect(StyleSheet.flatten(cell.props.style)).toEqual(before);
  expect(StyleSheet.flatten(plane.props.style).transform).toEqual([{ translateY: -300 }]);
  viewWindow.value.offset = 460;
  await view.rerender(<HistoryGridLayer {...props} />);
  expect(StyleSheet.flatten(plane.props.style).transform[0]).toEqual({ translateY: -460 });
  await view.unmount();
});

test('顶部换列时不能在第一张图上方露出空行', () => {
  const viewport = {
    width: 360,
    size: 150,
    pivot: 2,
    pivotY: 90,
    offset: 0,
    columns: 3,
    trailing: false,
    nativeSize: 120,
    correction: 0,
  };
  expect(gridLayerLayout(viewport, 3).shiftY).toBe(0);
  expect(gridCellAtPoint(viewport, 30, 15, 12)).toEqual({ columns: 3, index: 0 });
  // 列表中段仍按手指位置重排；接近顶部时第一行最多移到视口上沿。
  expect(gridLayerLayout({ ...viewport, offset: 120 }, 3).shiftY).toBe(90);
  expect(gridLayerLayout({ ...viewport, offset: 40 }, 3).shiftY).toBe(40);
});

test('从列表顶部放大时用第一张图作锚点，滚入列表后仍以手指下的图片为锚点', () => {
  const viewport = {
    width: 360,
    size: 120,
    pivot: 0,
    pivotY: 0,
    offset: 0,
    columns: 3,
    trailing: false,
    nativeSize: 120,
    correction: 0,
  };
  const top = gridLayerPinchAnchor(viewport, 290, 175, 24);
  expect([top.index, top.start.y, top.yFraction]).toEqual([0, 0, 0]);
  const enlarged = gridGeometry(360, 2, 24);
  expect(anchoredOffset(enlarged, top, 175, 480, 24)).toBe(0);
  expect(anchoredOffset(enlarged, top, 125, 480, 24)).toBe(50);
  const scrolled = gridLayerPinchAnchor({ ...viewport, offset: 90 }, 290, 175, 24);
  expect(scrolled.index).toBe(8);
  expect(scrolled.yFraction).toBeCloseTo(25 / 120);
});

test('一到五列之间来回缩放时首列保持左对齐，右侧露出的列可以直接命中', () => {
  const { viewport } = gridLayer();
  const width = 390;
  for (let columns = 1; columns < 5; columns++) {
    for (const fraction of [0.1, 0.5, 0.9]) {
      viewport.size = width / (columns + fraction);
      for (const trailing of [true, false]) {
        viewport.columns = trailing ? columns : columns + 1;
        viewport.trailing = trailing;
        const y = viewport.size / 2;
        expect(gridCellAtPoint(viewport, 3, y, 40).index).toBe(0);
        const edge = columns * viewport.size;
        expect(gridCellAtPoint(viewport, edge + 1, y, 40).index).toBe(-1);
        expect(gridCellAtPoint(viewport, edge + 3, y, 40).index).toBe(columns);
      }
    }
  }
});

test('右缘按新列数命中，边距固定为两点', () => {
  const viewport = {
    offset: 0,
    columns: 4,
    trailing: false,
    nativeSize: 120,
    size: 90,
    pivot: 0,
    pivotY: 0,
    correction: 0,
  };
  expect(gridCellAtPoint(viewport, 300, 30, 20)).toEqual({ columns: 4, index: 3 });
  expect(gridCellAtPoint(viewport, 30, 120, 20)).toEqual({ columns: 4, index: 4 });
  expect(gridCellAtPoint(viewport, 2, 30, 20).index).toBe(0);
  expect(gridCellAtPoint(viewport, 1.9, 30, 20).index).toBe(-1);
});

function animatedTranslate(node: TestInstance) {
  const style = node.props.style[node.props.style.length - 1];
  const hook = jest.mocked(useAnimatedStyle);
  const call = hook.mock.results.findIndex((result) => result.value === style);
  return () =>
    (hook.mock.calls[call][0]() as { transform: { translateX: number }[] }).transform[0].translateX;
}

test('历史分类指示条的层级限制在分类栏内，不覆盖分词面板', async () => {
  const view = await render(
    <HistoryCategoryPager
      navigationState={{ index: 0, routes: [{ key: 'All' }, { key: 'Text' }] }}
      initialWidth={320}
      nativePaging
      onIndexChange={jest.fn()}
      renderScene={() => null}
    />
  );
  const tabs = view.container.queryAll((node) => node.props.role === 'tablist')[0];
  expect(StyleSheet.flatten(tabs.props.style).isolation).toBe('isolate');
  await view.unmount();
});

test('图片页横拖途中加入第二指时立即回正，短拖松手在 UI 线程回弹', async () => {
  const routes = ['Text', 'Image', 'File'].map((key) => ({ key }));
  const selected = jest.fn();
  let canPressImage!: () => boolean;
  let imageGesture!: ManualGesture;
  function ImageScene() {
    imageGesture = useManualGesture({});
    useImagePageGesture(useSimultaneousGestures(imageGesture));
    canPressImage = useCategorySwipe()!.canPressImage;
    return null;
  }
  const view = await render(
    <HistoryCategoryPager
      navigationState={{ index: 1, routes }}
      initialWidth={320}
      nativePaging={false}
      onIndexChange={selected}
      renderScene={({ route }) => (route.key === 'Image' ? <ImageScene /> : null)}
    />
  );
  const gesture = hostNode(view, 'GestureDetector').props.gesture.gestures[0] as PanGesture;
  const input = touches(gesture);
  const pan = createGestureController(gesture);
  const a = { id: 0, absoluteX: 150, absoluteY: 180 },
    b = { ...a, id: 1 };
  const stripX = animatedTranslate(hostNodes(view, 'AnimatedThumbnail')[1]);
  jest.mocked(scrollTo).mockClear();
  expect(canPressImage()).toBe(true);
  pan.begin();
  const lower = { ...a, absoluteY: a.absoluteY + 70 };
  input.down([a]);
  input.move([lower]);
  expect(GestureStateManager.fail).not.toHaveBeenCalled();
  expect(GestureStateManager.activate).not.toHaveBeenCalled();
  input.down([lower, b]);
  input.up([lower, b], [b]);
  input.move([{ ...lower, absoluteX: lower.absoluteX - 40 }]);
  expect(GestureStateManager.activate).toHaveBeenCalledTimes(1);
  pan.cancel();
  pan.begin();
  input.down([a]);
  input.down([a, b]);
  input.up([a, b], [b]);
  pan.activate();
  input.move([{ ...a, absoluteX: a.absoluteX + 40 }], State.ACTIVE);
  expect(GestureStateManager.activate).toHaveBeenCalledTimes(1);
  input.down([a, b]);
  input.up([a, b], [b]);
  const diagonal = { ...a, absoluteX: a.absoluteX - 48, absoluteY: a.absoluteY + 44 };
  input.move([diagonal]);
  pan.update({ ...diagonal });
  pan.update({ ...a, absoluteX: a.absoluteX - 120 });
  expect(GestureStateManager.activate).toHaveBeenCalledTimes(1);
  expect(stripX()).toBe(-320);
  pan.cancel();
  pan.begin();
  input.down([a]);
  pan.activate();
  pan.update({ absoluteX: 80, absoluteY: a.absoluteY });
  expect(canPressImage()).toBe(false);
  await act(() => input.down([a, b]));
  expect(scrollTo).not.toHaveBeenCalled();
  expect(stripX()).toBe(-320);
  const twoFingers = { absoluteX: 45, numberOfPointers: 2 };
  pan.update(twoFingers);
  input.up([a, b], [b]);
  pan.update({ absoluteX: 132, absoluteY: 180 });
  await act(() => pan.end({ absoluteX: 132 }));
  expect(hostNode(view, 'GestureDetector').props.gesture.gestures).toContain(imageGesture);
  expect(canPressImage()).toBe(false);
  pan.begin();
  input.down([a]);
  pan.activate();
  pan.update({ absoluteX: 168, absoluteY: a.absoluteY });
  const busyJS = jest.spyOn(worklets, 'scheduleOnRN').mockImplementation(() => {});
  try {
    await act(() => pan.end({ absoluteX: 168 }));
  } finally {
    busyJS.mockRestore();
  }
  expect(withTiming).toHaveBeenLastCalledWith(
    320,
    { duration: 230, easing: expect.any(Function) },
    expect.any(Function)
  );
  await view.unmount();
});

test('分类输入不变时复用横滑手势，切换读屏模式时保留检测器', async () => {
  const routes = [{ key: 'Text' }, { key: 'Image' }];
  const props = { initialWidth: 320, onIndexChange: jest.fn(), renderScene: () => null };
  const pager = (nativePaging: boolean) => (
    <HistoryCategoryPager
      {...props}
      navigationState={{ index: 0, routes }}
      nativePaging={nativePaging}
    />
  );
  const view = await render(pager(false));
  const detector = hostNode(view, 'GestureDetector');
  const pan = () => detector.props.gesture.gestures[0] as PanGesture;
  const initial = pan();
  await view.rerender(pager(false));
  expect(pan()).toBe(initial);
  await view.rerender(pager(true));
  expect(hostNode(view, 'GestureDetector')).toBe(detector);
  expect(pan().handlerTag).toBe(initial.handlerTag);
  expect(pan().config.enabled).toBe(false);
});

test('连续三次横滑从全部到文件，文件的两侧仍是图片和收藏', async () => {
  const routes = ['All', 'Text', 'Image', 'File', 'Favorites'].map((key) => ({ key }));
  const selected = jest.fn();
  const view = await render(
    <HistoryCategoryPager
      navigationState={{ index: 0, routes }}
      initialWidth={320}
      nativePaging={false}
      onIndexChange={selected}
      renderScene={() => null}
    />
  );
  const [marker, strip] = hostNodes(view, 'AnimatedThumbnail');
  const indicatorX = animatedTranslate(marker);
  const stripX = animatedTranslate(strip);
  expect(indicatorX()).toBe(0);
  const swipe = async (dx: number) => {
    const start = indicatorX();
    const gesture = hostNode(view, 'GestureDetector').props.gesture.gestures[0] as PanGesture;
    const input = touches(gesture);
    const pan = createGestureController(gesture);
    const point = { id: 0, absoluteX: 160, absoluteY: 160, x: 160, y: 160 };
    const end = { ...point, absoluteX: 160 + dx, x: 160 + dx };
    await act(() => {
      pan.begin();
      input.down([point]);
      pan.activate();
      pan.update({ absoluteX: end.absoluteX, absoluteY: end.absoluteY });
      expect(indicatorX()).toBeCloseTo(start - dx / routes.length);
      expect(stripX()).toBeCloseTo(-indicatorX() * routes.length);
      pan.end({ absoluteX: end.absoluteX });
    });
    return jest.mocked(withTiming).mock.lastCall!;
  };
  const first = await swipe(-110);
  const pages = () => strip.props.children;
  expect(
    pages().every(
      (scene: React.ReactElement<{ pointerEvents?: string }>) =>
        scene.props.pointerEvents === 'none'
    )
  ).toBe(true);
  const second = await swipe(-110);
  const third = await swipe(-110);
  expect([first[0], second[0], third[0]]).toEqual([320, 640, 960]);
  await act(() => {
    third[2]!(true);
    second[2]!(true);
    first[2]!(true);
  });
  expect(selected.mock.calls).toEqual([[3]]);
  expect(indicatorX()).toBe(192);
  expect(hostNodes(view, 'AnimatedThumbnail')[0]).toBe(marker);
  const favorite = await swipe(-110);
  expect(favorite[0]).toBe(1280);
  await act(() => favorite[2]!(true));
  const file = await swipe(110);
  await act(() => file[2]!(true));
  const image = await swipe(110);
  expect(image[0]).toBe(640);
  await view.unmount();
});

test('原生辅助滑动接管时忽略上次惯性的结束事件', async () => {
  const selected = jest.fn();
  const routes = ['All', 'Text', 'Image', 'File'].map((key) => ({ key }));
  const view = await render(
    <HistoryCategoryPager
      navigationState={{ index: 0, routes }}
      initialWidth={320}
      nativePaging
      onIndexChange={selected}
      renderScene={() => null}
    />
  );
  const scroll = hostNode(view, 'RCTScrollView');
  const nativeOffsetChanged = jest.mocked(useAnimatedReaction).mock.lastCall![1];
  await act(() => nativeOffsetChanged({ x: 640, width: 640 }, { x: 640, width: 320 }));
  expect(selected).not.toHaveBeenCalled();
  await act(() => nativeOffsetChanged({ x: 320, width: 320 }, { x: 275, width: 320 }));
  expect(selected).toHaveBeenLastCalledWith(1);
  selected.mockClear();
  expect(scroll.props.scrollEnabled).toBe(true);
  await act(() => {
    scroll.props.onScrollBeginDrag();
    scroll.props.onScrollEndDrag({
      nativeEvent: { contentOffset: { x: 280 }, velocity: { x: 1 } },
    });
    scroll.props.onScrollBeginDrag();
    scroll.props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: 320 } } });
  });
  expect(selected).not.toHaveBeenCalled();
  await act(() => {
    scroll.props.onScrollEndDrag({
      nativeEvent: { contentOffset: { x: 620 }, velocity: { x: 1 } },
    });
    scroll.props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: 640 } } });
  });
  expect(selected).toHaveBeenCalledWith(2);
  await act(() => {
    scroll.props.onScrollBeginDrag();
    scroll.props.onScrollEndDrag({
      nativeEvent: { contentOffset: { x: 590 }, velocity: { x: 1 } },
    });
  });
  await fireEvent.press(view.getAllByRole('tab')[3]);
  await act(() => {
    scroll.props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: 320 } } });
  });
  expect(selected).toHaveBeenLastCalledWith(3);
  await view.unmount();
});

test('在图片分类开关读屏时同步原生偏移并保留图片分类', async () => {
  const routes = ['All', 'Text', 'Image', 'File'].map((key) => ({ key }));
  const selected = jest.fn();
  const pager = (nativePaging: boolean) => (
    <HistoryCategoryPager
      navigationState={{ index: 2, routes }}
      initialWidth={320}
      nativePaging={nativePaging}
      onIndexChange={selected}
      renderScene={() => null}
    />
  );
  const view = await render(pager(false));
  const viewportWidth = () =>
    StyleSheet.flatten(hostNodes(view, 'AnimatedThumbnail')[1].parent!.props.style).width;
  expect(viewportWidth()).toBe(1280);
  expect(hostNode(view, 'RCTScrollView').props.scrollEnabled).toBe(false);
  jest.mocked(scrollTo).mockClear();
  await view.rerender(pager(true));
  expect(viewportWidth()).toBe(1280);
  expect(hostNode(view, 'RCTScrollView').props.scrollEnabled).toBe(true);
  expect(scrollTo).toHaveBeenCalledWith(expect.anything(), 640, 0, false);
  expect(animatedTranslate(hostNodes(view, 'AnimatedThumbnail')[0])()).toBe(160);
  expect(animatedTranslate(hostNodes(view, 'AnimatedThumbnail')[1])()).toBe(0);
  expect(selected).not.toHaveBeenCalledWith(0);
  jest.mocked(scrollTo).mockClear();
  await view.rerender(pager(false));
  expect(scrollTo).toHaveBeenCalledWith(expect.anything(), 0, 0, false);
  expect(animatedTranslate(hostNodes(view, 'AnimatedThumbnail')[1])()).toBe(-640);
  expect(selected).toHaveBeenLastCalledWith(2);
  await view.unmount();
});
