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
import { AppState, Platform, StyleSheet, View } from 'react-native';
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
  HistoryGridLayer,
  gridBlendAt,
  gridCellAtPoint,
  gridLayerLayout,
  gridLayerPinchAnchor,
  useGridCrossfade,
} from '@/components/HistoryGridLayer';
import { anchoredOffset, gridGeometry } from '@/components/historyGridMotion';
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
jest.mock('expo-image', () => ({
  Image: (props: React.ComponentProps<typeof MockImage>) => <MockImage {...props} />,
}));
const mockScrollTo = jest.fn();
function MockGridScroll({ ref, ...props }: { ref: React.Ref<{ scrollTo: typeof mockScrollTo }> }) {
  React.useImperativeHandle(ref, () => ({ scrollTo: mockScrollTo }), []);
  return React.createElement('NativeGridScroll', props);
}
beforeEach(() => {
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
jest.mock('expo-file-system', () => ({}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Icon' }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));

const item = {
  profileHash: 'test-item',
  fileUri: 'file:///history/item',
  dataName: 'motion.GIF',
} as HistoryItem;

test.each(['motion.GIF', 'image.png', undefined])(
  '缩略图 %s 在网格中使用稳定的绘制区域，预览仍使用原图',
  async (dataName) => {
    const record = { ...item, dataName };
    const display = { report: jest.fn(), layerFade: false, play: true };
    const view = await render(
      <GridThumbnailDisplay.Provider value={display}>
        <HistoryImage item={record} />
      </GridThumbnailDisplay.Provider>
    );
    const thumbnail = hostNode(view, 'ExpoImage');
    expect(thumbnail.props).toMatchObject({
      source: { uri: item.fileUri },
      autoplay: false,
      cachePolicy: 'memory',
      transition: 300,
      enforceEarlyResizing: true,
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

test('更换附件时停止旧动图，旧回调不能使新附件提前就绪或播放', async () => {
  const display = { report: jest.fn(), layerFade: true, play: true };
  const thumbnail = (fileUri: string) => (
    <GridThumbnailDisplay.Provider value={display}>
      <HistoryImage item={{ ...item, fileUri }} />
    </GridThumbnailDisplay.Provider>
  );
  const oldImage = mockAnimation();
  const newImage = mockAnimation();
  const gif = { source: { isAnimated: true } };
  mockImageHandle.mockImplementation((uri) => (uri === 'file:///old' ? oldImage : newImage));
  const view = await render(thumbnail('file:///old'));
  try {
    const previous = hostNode(view, 'ExpoImage').props;
    await act(() => {
      previous.onLoad(gif);
      previous.onDisplay();
    });
    await view.rerender(thumbnail('file:///new'));
    expect(oldImage.stopAnimating).toHaveBeenCalledTimes(1);
    display.report.mockClear();
    await act(() => previous.onDisplay());
    expect(display.report).not.toHaveBeenCalled();
    expect(oldImage.startAnimating).toHaveBeenCalledTimes(1);
    const current = hostNode(view, 'ExpoImage').props;
    await act(() => current.onDisplay());
    expect(display.report).toHaveBeenCalledWith(item.profileHash, 'file:///new', true);
    expect(newImage.startAnimating).not.toHaveBeenCalled();
    await act(() => current.onLoad(gif));
    expect(newImage.startAnimating).toHaveBeenCalledTimes(1);
  } finally {
    await view.unmount();
  }
  expect(newImage.stopAnimating).toHaveBeenCalledTimes(1);
});

test('屏外预载不播放，按可见行暂停和恢复，迟到的加载和显示事件使用最新位置', async () => {
  const data = Array.from({ length: 4 }, (_, i) => ({
    ...item,
    profileHash: String(i),
    fileUri: 'file:///' + i,
    dataName: undefined,
  }));
  const animations = data.map(mockAnimation);
  const viewWindow = { value: { offset: 0, height: 100, lead: 0, correction: 0 } };
  const props = {
    columns: 2,
    preloadEnabled: true,
    playAnimations: true,
    composition: { value: gridBlendAt({ columns: [2], from: [1], to: [1] }, 1) },
    data,
    renderItem: ({ item: entry }: { item: HistoryItem }) => <HistoryImage item={entry} />,
    viewport: {
      value: {
        offset: 0,
        width: 200,
        size: 100,
        pivot: 0,
        pivotY: 0,
        corrections: [],
        remaining: 0,
      },
    },
    viewWindow,
    width: 200,
  } as unknown as React.ComponentProps<typeof HistoryGridLayer>;
  mockImageHandle.mockImplementation(
    (uri) => animations[data.findIndex((entry) => entry.fileUri === uri)]
  );
  const view = await render(<HistoryGridLayer {...props} />);
  const [read, apply] = jest.mocked(useAnimatedReaction).mock.lastCall!;
  const scroll = async (offset: number) => {
    const previous = read();
    viewWindow.value.offset = offset;
    await act(() => apply(read(), previous));
  };
  const images = hostNodes(view, 'ExpoImage');
  const gif = { source: { isAnimated: true } };
  const lateDisplay = images[1].props.onDisplay;
  const lateLoad = images[2].props.onLoad;
  try {
    expect(images[2].props.autoplay).toBe(false);
    await act(() => {
      images[0].props.onLoad(gif);
      images[0].props.onDisplay();
      images[1].props.onLoad(gif);
      images[2].props.onDisplay();
      images[3].props.onLoad({ source: { isAnimated: false } });
      images[3].props.onDisplay();
    });
    expect(animations[0].startAnimating).toHaveBeenCalledTimes(1);
    expect(animations[1].startAnimating).not.toHaveBeenCalled();
    expect(animations[2].startAnimating).not.toHaveBeenCalled();
    await scroll(100);
    expect(animations[0].stopAnimating).toHaveBeenCalledTimes(1);
    await act(() => {
      lateDisplay();
      lateLoad(gif);
    });
    expect(animations[1].startAnimating).not.toHaveBeenCalled();
    expect(animations[2].startAnimating).toHaveBeenCalledTimes(1);
    await scroll(50);
    expect(animations[0].startAnimating).toHaveBeenCalledTimes(2);
    expect(animations[1].startAnimating).toHaveBeenCalledTimes(1);
    expect(animations[2].startAnimating).toHaveBeenCalledTimes(1);
    await scroll(0);
    expect(animations[2].stopAnimating).toHaveBeenCalledTimes(1);
    const previous = read();
    const viewport = props.viewport.value;
    viewport.size = 200;
    await act(() => apply(read(), previous));
    expect(animations[1].stopAnimating).toHaveBeenCalledTimes(1);
    expect(animations[0].stopAnimating).toHaveBeenCalledTimes(1);
    expect(animations[3].startAnimating).not.toHaveBeenCalled();
    expect(animations[3].stopAnimating).not.toHaveBeenCalled();
    expect(hostNodes(view, 'ExpoImage')[0]).toBe(images[0]);
  } finally {
    await view.unmount();
  }
});

test('实际列宽连续变化时新旧动图使用独立视图，加载后不改变单图过渡', async () => {
  const controls = [mockAnimation(), mockAnimation(), mockAnimation()];
  let next = 0;
  const layer = (width: number) => {
    const props = {
      columns: 2,
      playAnimations: true,
      composition: { value: gridBlendAt({ columns: [2], from: [1], to: [1] }, 1) },
      data: [item],
      renderItem: () => <HistoryImage item={item} />,
      viewport: {
        value: {
          offset: 0,
          width,
          size: width / 2,
          pivot: 0,
          pivotY: 0,
          corrections: [],
          remaining: 0,
        },
      },
      viewWindow: { value: { offset: 0, height: 100, lead: 0, correction: 0 } },
      width,
    } as unknown as React.ComponentProps<typeof HistoryGridLayer>;
    return <HistoryGridLayer {...props} />;
  };
  mockImageHandle.mockImplementation(() => controls[next++]);
  const view = await render(layer(300));
  try {
    for (const [index, width] of [300, 400, 300].entries()) {
      await view.rerender(layer(width));
      const image = hostNode(view, 'ExpoImage');
      expect(image.props.transition).toBe(300);
      await act(() => image.props.onLoad({ source: { isAnimated: true } }));
      await act(() => image.props.onDisplay());
      expect(image.props.transition).toBe(300);
      expect(controls[index].startAnimating).toHaveBeenCalledTimes(1);
    }
    expect(controls[0].stopAnimating).toHaveBeenCalledTimes(1);
    expect(controls[1].stopAnimating).toHaveBeenCalledTimes(1);
    expect(controls[2].stopAnimating).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

test('换列等待就绪和交叉淡化时只有主图层播放，隐藏网格后全部暂停', async () => {
  AppState.currentState = 'active';
  const controls = [mockAnimation(), mockAnimation()];
  let next = 0;
  const grid = (playAnimations: boolean) => (
    <HistoryImageGrid
      data={[item]}
      initialColumns={3}
      playAnimations={playAnimations}
      refreshing={false}
      renderItem={({ transitionOnly }) => transitionOnly && <HistoryImage item={item} />}
      ListEmptyComponent={() => null}
      onColumnsChange={jest.fn()}
      onPressItem={jest.fn()}
      onLongPressItem={jest.fn()}
    />
  );
  jest.mocked(useAnimatedReaction).mockClear();
  mockImageHandle.mockImplementation(() => controls[next++]);
  const view = await render(grid(true));
  const reactions = jest.mocked(useAnimatedReaction).mock.calls.slice();
  const display = async (index: number) => {
    const image = hostNodes(view, 'ExpoImage')[index];
    await act(() => {
      image.props.onLoad({ source: { isAnimated: true } });
      image.props.onDisplay();
    });
  };
  try {
    await display(0);
    const changeColumns = reactions.find(([read]) => read() === 3)![1];
    await act(() => changeColumns(2, 3));
    expect(hostNodes(view, 'ExpoImage')).toHaveLength(2);
    await display(1);
    expect(controls[0].startAnimating).toHaveBeenCalledTimes(1);
    expect(controls[0].stopAnimating).not.toHaveBeenCalled();
    expect(controls[1].startAnimating).not.toHaveBeenCalled();
    const [request, fade] = reactions.find(([read]) =>
      Object.hasOwn(read() as object, 'revision')
    )!;
    await act(() => fade(request(), null));
    const [range, update] = reactions.find(([read]) =>
      Object.hasOwn(read() as object, 'hitStart')
    )!;
    await act(() => update(range(), null));
    expect(controls[0].stopAnimating).toHaveBeenCalledTimes(1);
    expect(controls[1].startAnimating).toHaveBeenCalledTimes(1);
    await view.rerender(grid(false));
    expect(controls[1].stopAnimating).toHaveBeenCalledTimes(1);
    await view.rerender(grid(true));
    expect(controls[0].startAnimating).toHaveBeenCalledTimes(1);
    expect(controls[1].startAnimating).toHaveBeenCalledTimes(2);
  } finally {
    await view.unmount();
  }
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
      renderItem={({ transitionOnly }) => transitionOnly && <HistoryImage item={item} />}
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
    await act(() => {
      image.props.onLoad({ source: { isAnimated: true } });
      image.props.onDisplay();
    });
  };
  try {
    await display(0);
    await change('background');
    expect(controls[0].stopAnimating).toHaveBeenCalledTimes(1);
    await display(1);
    expect(controls[1].startAnimating).not.toHaveBeenCalled();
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

test('视觉图层与点击区域同属原生滚动内容', async () => {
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
  expect(within(content).getAllByTestId('thumbnail', { includeHiddenElements: true })).toHaveLength(
    1
  );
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

test('双指移动和吸附期间不驱动原生滚动，吸附结束只对齐一次', async () => {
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
  scroll.props.onContentSizeChange(750, 25000);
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
    const aligned = scroll.props.animatedProps[0].contentOffset.y;
    expect(aligned).toBeGreaterThan(900);
    await act(update);
    expect(scroll.props.animatedProps[0].contentOffset.y).toBe(aligned);
    expect(scrollTo).not.toHaveBeenCalled();
  } finally {
    frame.mockRestore();
    await view.unmount();
  }
});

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

test('调整格宽和松手时保持原生图片的解码尺寸，只缩放整层', async () => {
  const viewport = {
    value: { offset: 0, width: 300, size: 100, pivot: 0, pivotY: 0, corrections: [], remaining: 0 },
  };
  const viewWindow = { value: { offset: 0, height: 300, lead: 0, correction: 0 } };
  const props = {
    columns: 3,
    composition: { value: { alpha: [0, 0, 1, 0.5], dominant: 3 } },
    data: [item],
    renderItem: () => null,
    viewport,
    viewWindow,
    width: 300,
  } as unknown as React.ComponentProps<typeof HistoryGridLayer>;
  const view = await render(<HistoryGridLayer {...props} />);
  const plane = hostNodes(view, 'AnimatedThumbnail')[1];
  const cell = hostNodes(view, 'AnimatedThumbnail')[2];
  viewWindow.value.offset = 300;
  viewport.value.size = 90;
  await view.rerender(<HistoryGridLayer {...props} />);
  expect(hostNodes(view, 'AnimatedThumbnail')[2]).toBe(cell);
  expect(StyleSheet.flatten(cell.props.style)).toMatchObject({ width: 100, height: 100 });
  const clip = hostNodes(view, 'AnimatedThumbnail')[0];
  expect(StyleSheet.flatten(clip.props.style).transform).toEqual([{ translateY: 225 }]);
  expect(StyleSheet.flatten(plane.props.style).transform).toEqual([
    { translateY: -225 },
    { scale: 0.9 },
  ]);
  viewWindow.value.correction = -160;
  await view.rerender(<HistoryGridLayer {...props} />);
  expect(StyleSheet.flatten(clip.props.style).transform).toEqual([{ translateY: 65 }]);
  expect(StyleSheet.flatten(plane.props.style).transform[0]).toEqual({ translateY: -225 });
  await view.unmount();
});

test('换列等到当前可见缩略图已显示，解码失败显示占位，屏外预取不阻塞', async () => {
  const data = Array.from({ length: 6 }, (_, i) => ({
    ...item,
    profileHash: String(i),
    fileUri: 'file:///' + i,
  }));
  const markReady = jest.fn();
  const props = {
    columns: 2,
    revision: 7,
    markReady,
    preloadEnabled: true,
    composition: { value: gridBlendAt({ columns: [3], from: [1], to: [1] }, 1) },
    data,
    renderItem: ({ item: entry }: { item: HistoryItem }) => <HistoryImage item={entry} />,
    viewport: {
      value: {
        offset: 0,
        width: 200,
        size: 100,
        pivot: 0,
        pivotY: 0,
        corrections: [],
        remaining: 0,
      },
    },
    viewWindow: { value: { offset: 0, height: 100, lead: 0, correction: 0 } },
    width: 200,
  } as unknown as React.ComponentProps<typeof HistoryGridLayer>;
  // 固定在同一帧内核对显示回调，避免下一帧的屏外预载额外读取窗口。
  jest.useFakeTimers();
  try {
    const view = await render(<HistoryGridLayer {...props} />);
    const images = hostNodes(view, 'ExpoImage');
    expect(images.length).toBeGreaterThan(2);
    expect(images[0].props.transition).toBe(0);
    const windowRead = jest.fn(() => ({ offset: 0, height: 100, lead: 0, correction: 0 }));
    Object.defineProperty(props.viewWindow, 'value', { get: windowRead });
    await act(() => images[0].props.onDisplay());
    expect(windowRead).not.toHaveBeenCalled();
    expect(markReady).not.toHaveBeenCalled();
    await act(() => images[1].props.onError());
    expect(windowRead).toHaveBeenCalledTimes(1);
    expect(markReady).toHaveBeenCalledWith(7);
    await view.unmount();
  } finally {
    jest.useRealTimers();
  }
});

test('中途换目标保留底图；按合成后的可见比例决定命中，并在 300 毫秒内过渡', async () => {
  expect(gridBlendAt({ columns: [3, 4, 6], from: [1, 0.6, 0], to: [1, 0.6, 1] }, 0).dominant).toBe(
    4
  );
  const halfway = gridBlendAt({ columns: [3, 4, 6], from: [1, 0.6, 0], to: [1, 0.6, 1] }, 0.5);
  expect(halfway.alpha[3]).toBe(1);
  expect(halfway.dominant).toBe(6);
  const { result } = await renderHook(() => useGridCrossfade(3));
  await act(() => result.current.selectLayer(4));
  const stale = result.current.revision;
  await act(() => result.current.selectLayer(6));
  expect(result.current.columns).toEqual([3, 4, 6]);
  const [read, apply] = jest.mocked(useAnimatedReaction).mock.lastCall!;
  await act(() => result.current.markReady(stale));
  expect(read()).toMatchObject({ columns: [3] });
  await act(() => result.current.markReady(result.current.revision));
  expect(read()).toMatchObject({ active: 6 });
  await act(() => apply(read(), null));
  expect(withTiming).toHaveBeenLastCalledWith(1, { duration: 300 }, expect.any(Function));
});

test('顶部换列时，淡出的旧布局和淡入的新布局都不能在第一张图上方露出空行', () => {
  const viewport = {
    width: 360,
    size: 150,
    pivot: 2,
    pivotY: 90,
    offset: 0,
    corrections: [],
    remaining: 0,
  };
  const layers = gridBlendAt({ columns: [3, 2], from: [1, 0], to: [1, 1] }, 0.25);
  expect(gridLayerLayout(viewport, 3).shiftY).toBe(0);
  expect(gridCellAtPoint(viewport, layers, 30, 15, 12)).toEqual({ columns: 3, index: 0 });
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
    corrections: [],
    remaining: 0,
  };
  const blend = gridBlendAt({ columns: [3], from: [1], to: [1] }, 1);
  const top = gridLayerPinchAnchor(viewport, blend, 290, 175, 24);
  expect([top.index, top.start.y, top.yFraction]).toEqual([0, 0, 0]);
  const enlarged = gridGeometry(360, 2, 24);
  expect(anchoredOffset(enlarged, top, 175, 480, 24)).toBe(0);
  expect(anchoredOffset(enlarged, top, 125, 480, 24)).toBe(50);
  const scrolled = gridLayerPinchAnchor({ ...viewport, offset: 90 }, blend, 290, 175, 24);
  expect(scrolled.index).toBe(8);
  expect(scrolled.yFraction).toBeCloseTo(25 / 120);
});

test('次要图层露在右侧的图片仍能点中', () => {
  const viewport = {
    offset: 0,
    width: 360,
    size: 90,
    pivot: 0,
    pivotY: 0,
    corrections: [],
    remaining: 0,
  };
  const layers = gridBlendAt({ columns: [3, 4], from: [1, 0], to: [1, 1] }, 0.2);
  expect(gridCellAtPoint(viewport, layers, 300, 30, 20)).toEqual({ columns: 4, index: 3 });
  const tied = gridBlendAt({ columns: [3, 4], from: [1, 0], to: [1, 1] }, 0.5);
  expect(gridCellAtPoint(viewport, tied, 30, 120, 20)).toEqual({ columns: 4, index: 4 });
  const scaled = { ...viewport, size: 135 };
  expect(gridCellAtPoint(scaled, layers, 2.1, 30, 20).index).toBe(-1);
  expect(gridCellAtPoint(viewport, layers, 30, 120, 20)).toEqual({ columns: 3, index: 3 });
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
