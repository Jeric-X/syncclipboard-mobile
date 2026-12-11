import React from 'react';
// @ts-expect-error react-test-renderer 未提供类型声明
import TestRenderer, { act } from 'react-test-renderer';
import { Animated, Image, Platform, RefreshControl, StyleSheet, View } from 'react-native';
import type { GestureTouchEvent } from 'react-native-gesture-handler';
import { scrollTo, useAnimatedReaction, withTiming } from 'react-native-reanimated';
import { Image as ExpoImage } from 'expo-image';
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
import { HistoryImage, HistoryThumbnailFrame } from '@/components/HistoryImageTile';
import { HistoryImageGrid } from '@/components/HistoryImageGrid';
import { HistoryCategoryPager } from '@/components/HistoryCategoryPager';
import { gridTouchSample, useHistoryGridTouch } from '@/components/useHistoryGridTouch';
import type { HistoryItem } from '@/types/clipboard';

jest.mock('@/components/useHistoryGridTouch', () => {
  const actual = jest.requireActual('@/components/useHistoryGridTouch');
  return { ...actual, useHistoryGridTouch: jest.fn(actual.useHistoryGridTouch) };
});
jest.mock('react-native-worklets', () => ({
  scheduleOnUI: (callback: (...args: unknown[]) => void, ...args: unknown[]) => callback(...args),
  scheduleOnRN: (callback: (...args: unknown[]) => void, ...args: unknown[]) => callback(...args),
}));
jest.mock('react-native-gesture-handler', () => ({
  GestureDetector: 'GestureDetector',
  Gesture: jest.requireActual(
    'react-native-gesture-handler/lib/commonjs/handlers/gestures/gestureObjects'
  ).GestureObjects,
}));
jest.mock('@/hooks/useHistoryDisplaySettings', () => ({
  MIN_GRID_COLUMNS: 1,
  MAX_GRID_COLUMNS: 6,
}));
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: {
    View: 'AnimatedThumbnail',
    ScrollView: 'NativeGridScroll',
    createAnimatedComponent: (component: unknown) => component,
  },
  useAnimatedScrollHandler: (handler: { onScroll: unknown }) => handler.onScroll,
  Easing: { out: () => undefined, cubic: jest.fn() },
  useAnimatedProps: (read: () => { contentOffset?: unknown }) => ({
    get contentOffset() {
      return read().contentOffset;
    },
  }),
  useSharedValue: (initial: number) =>
    jest.requireActual('react').useRef({ value: initial }).current,
  ReduceMotion: { Never: 'never' },
  useScrollOffset: () => ({ value: 320 }),
  useAnimatedRef: () => jest.requireActual('react').useRef(jest.fn()).current,
  scrollTo: jest.fn(),
  cancelAnimation: jest.fn(),
  withTiming: jest.fn((value: number) => value),
  withDelay: (_delay: number, value: number) => value,
  useDerivedValue: (read: () => unknown) => ({
    get value() {
      return read();
    },
  }),
  useAnimatedStyle: (read: () => unknown) => read(),
  useAnimatedReaction: jest.fn(),
}));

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
  (dataName) => {
    const record = { ...item, dataName };
    const renderFrame = jest.fn((children: React.ReactNode) => <>{children}</>);
    let view: ReturnType<typeof TestRenderer.create>;
    act(() => {
      view = TestRenderer.create(
        <HistoryThumbnailFrame.Provider value={renderFrame}>
          <HistoryImage item={record} />
        </HistoryThumbnailFrame.Provider>
      );
    });
    expect(renderFrame).toHaveBeenCalled();
    const thumbnail = view.root.findByType(ExpoImage);
    expect(thumbnail.props).toMatchObject({
      source: { uri: item.fileUri },
      autoplay: true,
      cachePolicy: 'memory',
      transition: 300,
      enforceEarlyResizing: true,
      contentFit: 'cover',
    });
    act(() => {
      view.update(<HistoryImage item={item} fullSize />);
    });
    expect(view.root.findByType(Image).props.resizeMode).toBe('contain');
    act(() => view.unmount());
  }
);

test('滚动窗口移动时只渲染新进入窗口的图片', () => {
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
  let view: ReturnType<typeof TestRenderer.create>;
  act(() => {
    view = TestRenderer.create(window(0));
  });
  renderItem.mockClear();
  act(() => view.update(window(1)));
  expect(renderItem.mock.calls).toEqual([[{ item: records[2], transitionOnly: true }]]);
  act(() => view.unmount());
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

test('首次横拖可以中途改为缩放，第三指抬起后仍屏蔽分类，剩余一指可继续纵拖', () => {
  const actions = {
    beginPinch: jest.fn(),
    movePinch: jest.fn(),
    endPinch: jest.fn(),
    onSwipeDrag: jest.fn(),
    onSwipe: jest.fn(),
    scrollBy: jest.fn(),
    remainingHold: jest.fn(),
    armRemainingHold: jest.fn(),
  };
  let controller!: ReturnType<typeof useHistoryGridTouch>;
  function Harness() {
    controller = useHistoryGridTouch(actions);
    return null;
  }
  let view: ReturnType<typeof TestRenderer.create>;
  act(() => {
    view = TestRenderer.create(<Harness />);
  });
  const { handlers } = controller.touch;
  const manager = {
    activate: jest.fn(),
    begin: jest.fn(),
    end: jest.fn(),
    fail: jest.fn(),
    handlerTag: 1,
  };
  const point = (id: number, x: number, y = 80) => ({ id, x, y, absoluteX: x, absoluteY: y });
  type Point = ReturnType<typeof point>;
  const event = (allTouches: Point[], changedTouches: Point[] = []) =>
    ({
      allTouches,
      changedTouches,
      numberOfTouches: allTouches.length - changedTouches.length,
    }) as GestureTouchEvent;
  const a = point(0, 95),
    b = point(1, 170),
    c = point(2, 200);
  handlers.onTouchesDown!(event([point(0, 10)]), manager);
  handlers.onTouchesMove!(event([a]), manager);
  // 原生纵向惯性可以先持有手势。分类页必须等手动识别器真正激活才跟手。
  expect(actions.onSwipeDrag).not.toHaveBeenCalled();
  const activate = () =>
    handlers.onStart!({} as Parameters<NonNullable<typeof handlers.onStart>>[0]);
  activate();
  manager.activate.mockImplementation(activate);
  expect(actions.onSwipeDrag).toHaveBeenLastCalledWith(85);
  handlers.onTouchesDown!(event([a, b]), manager);
  expect(actions.onSwipeDrag).toHaveBeenLastCalledWith(0);
  handlers.onTouchesDown!(event([a, b, c]), manager);
  handlers.onTouchesUp!(event([a, b, c], [c]), manager);
  handlers.onTouchesMove!(event([a, point(1, 140)]), manager);
  expect(manager.activate).toHaveBeenCalledTimes(1);
  expect(actions.movePinch).toHaveBeenLastCalledWith(45);
  expect(actions.endPinch).not.toHaveBeenCalled();
  expect(actions.scrollBy).not.toHaveBeenCalled();
  handlers.onTouchesUp!(event([a, b], [b]), manager);
  expect(actions.endPinch).toHaveBeenCalledTimes(1);
  handlers.onTouchesMove!(event([point(0, 95, 48)]), manager);
  expect(actions.scrollBy).toHaveBeenCalledWith(32);
  handlers.onTouchesUp!(event([a], [a]), manager);
  expect(actions.onSwipe).not.toHaveBeenCalled();
  expect(controller.owned.value).toBe(false);
  handlers.onTouchesDown!(event([a]), manager);
  handlers.onTouchesDown!(event([a, b]), manager);
  handlers.onTouchesCancelled!(event([a, b], [a, b]), manager);
  expect(controller.owned.value).toBe(false);
  expect(actions.endPinch).toHaveBeenCalledTimes(2);
  handlers.onTouchesDown!(event([a]), manager);
  handlers.onTouchesMove!(event([point(0, 170)]), manager);
  handlers.onTouchesCancelled!(event([point(0, 170)], [point(0, 170)]), manager);
  expect(actions.onSwipe).not.toHaveBeenCalled();
  handlers.onTouchesDown!(event([point(0, 10)]), manager);
  handlers.onTouchesMove!(event([point(0, 48)]), manager);
  const release = point(0, 55);
  handlers.onTouchesUp!(event([release], [release]), manager);
  expect(actions.onSwipe).toHaveBeenCalledWith(-1);
  actions.onSwipe.mockClear();
  handlers.onTouchesDown!(event([a]), manager);
  controller.consumeHold();
  handlers.onTouchesMove!(event([point(0, 170)]), manager);
  handlers.onTouchesUp!(event([point(0, 170)], [point(0, 170)]), manager);
  expect(actions.onSwipe).not.toHaveBeenCalled();
  act(() => view.unmount());
});

test('视觉图层与点击区域同属原生滚动内容', () => {
  let view: ReturnType<typeof TestRenderer.create>;
  act(() => {
    view = TestRenderer.create(
      <HistoryImageGrid
        data={[item]}
        initialColumns={3}
        refreshing={false}
        renderItem={({ transitionOnly }) => (
          <View testID={transitionOnly ? 'thumbnail' : 'hit-target'} />
        )}
        ListEmptyComponent={() => null}
        onColumnsChange={jest.fn()}
        onPressItem={jest.fn()}
        onLongPressItem={jest.fn()}
        onSwipeDrag={jest.fn()}
        onSwipe={jest.fn()}
      />
    );
  });
  const content = view.root.findByType('NativeGridScroll');
  expect(content.findAllByType(HistoryGridLayer)).toHaveLength(1);
  expect(content.findByProps({ testID: 'hit-target' })).toBeDefined();
  act(() => view.unmount());
});

test('Android 启用下拉刷新时，位置更新直接绑定到内层滚动容器', () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'android');
  let view: ReturnType<typeof TestRenderer.create>;
  try {
    act(() => {
      view = TestRenderer.create(
        <HistoryImageGrid
          data={[item]}
          initialColumns={3}
          refreshing={false}
          renderItem={() => null}
          ListEmptyComponent={() => null}
          onRefresh={jest.fn()}
          onColumnsChange={jest.fn()}
          onPressItem={jest.fn()}
          onLongPressItem={jest.fn()}
          onSwipeDrag={jest.fn()}
          onSwipe={jest.fn()}
        />
      );
    });
    const refresh = view.root.findByType(RefreshControl);
    const scroll = refresh.props.children.props.children;
    expect(scroll.type).toBe('NativeGridScroll');
    expect(scroll.props.refreshControl).toBeUndefined();
    expect(scroll.props.animatedProps.contentOffset).toEqual({ x: 0, y: 0 });
  } finally {
    if (view) {
      act(() => view.unmount());
    }
    platform.restore();
  }
});

test('两指同向上下移动只传递指距，松开一指后重新判定纵拖', () => {
  const actions = {
    beginPinch: jest.fn(),
    movePinch: jest.fn(),
    endPinch: jest.fn(),
    onSwipeDrag: jest.fn(),
    onSwipe: jest.fn(),
    scrollBy: jest.fn(),
    remainingHold: jest.fn(),
    armRemainingHold: () => -1,
  };
  let touch!: ReturnType<typeof useHistoryGridTouch>['touch'];
  function Harness() {
    touch = useHistoryGridTouch(actions).touch;
    return null;
  }
  let view: ReturnType<typeof TestRenderer.create>;
  act(() => {
    view = TestRenderer.create(<Harness />);
  });
  const manager = { activate: jest.fn(), end: jest.fn(), fail: jest.fn() } as never;
  const pts = (y: number, x = 100) => [
    { id: 0, x: 20, y },
    { id: 1, x, y },
  ];
  const event = (allTouches: ReturnType<typeof pts>, changedTouches = allTouches) =>
    ({ allTouches, changedTouches }) as GestureTouchEvent;
  touch.handlers.onTouchesDown!(event(pts(200)), manager);
  touch.handlers.onTouchesMove!(event(pts(450)), manager);
  touch.handlers.onTouchesMove!(event(pts(90)), manager);
  touch.handlers.onTouchesMove!(event(pts(500, 140)), manager);
  expect(actions.beginPinch).toHaveBeenCalledTimes(1);
  expect(actions.beginPinch).toHaveBeenCalledWith(60, 200, 80);
  expect(actions.movePinch.mock.calls).toEqual([[80], [80], [120]]);
  expect(actions.scrollBy).not.toHaveBeenCalled();
  expect(actions.onSwipeDrag).not.toHaveBeenCalled();
  touch.handlers.onTouchesUp!(event(pts(500, 140), [pts(500, 140)[1]]), manager);
  touch.handlers.onTouchesMove!(event([pts(465)[0]]), manager);
  expect(actions.scrollBy).toHaveBeenCalledWith(35);
  act(() => view.unmount());
});

test('双指移动和吸附期间不驱动原生滚动，吸附结束只对齐一次', () => {
  const records = Array.from({ length: 96 }, (_, index) => ({
    ...item,
    profileHash: String(index),
  }));
  jest.mocked(useAnimatedReaction).mockClear();
  jest.mocked(scrollTo).mockClear();
  let view: ReturnType<typeof TestRenderer.create>;
  act(() => {
    view = TestRenderer.create(
      <HistoryImageGrid
        data={records}
        initialColumns={3}
        refreshing={false}
        renderItem={() => null}
        ListEmptyComponent={() => null}
        onColumnsChange={jest.fn()}
        onPressItem={jest.fn()}
        onLongPressItem={jest.fn()}
        onSwipeDrag={jest.fn()}
        onSwipe={jest.fn()}
      />
    );
  });
  const scroll = view.root.findByType('NativeGridScroll');
  scroll.props.onContentSizeChange(750, 25000);
  scroll.props.onScroll({ contentOffset: { y: 900 } });
  const actions = jest.mocked(useHistoryGridTouch).mock.lastCall![0];
  const reactions = [...jest.mocked(useAnimatedReaction).mock.calls];
  const update = () => reactions.forEach(([read, apply]) => apply(read(), null));
  const frame = jest.spyOn(global, 'requestAnimationFrame').mockImplementation(() => 1);
  try {
    act(() => {
      actions.beginPinch(60, 180, 100);
      actions.movePinch(162);
      const follow = frame.mock.lastCall![0];
      follow(16);
      update();
    });
    expect(scrollTo).not.toHaveBeenCalled();
    act(() => actions.endPinch());
    const finish = jest.mocked(withTiming).mock.lastCall![2]!;
    act(update);
    expect(scrollTo).not.toHaveBeenCalled();
    expect(scroll.props.animatedProps.contentOffset.y).toBe(900);
    act(() => finish(true));
    const aligned = scroll.props.animatedProps.contentOffset.y;
    expect(aligned).toBeGreaterThan(900);
    act(update);
    expect(scroll.props.animatedProps.contentOffset.y).toBe(aligned);
    expect(scrollTo).not.toHaveBeenCalled();
  } finally {
    frame.mockRestore();
    act(() => view.unmount());
  }
});

test('调整格宽和松手时保持原生图片的解码尺寸，只缩放整层', () => {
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
  let view: ReturnType<typeof TestRenderer.create>;
  act(() => {
    view = TestRenderer.create(<HistoryGridLayer {...props} />);
  });
  const plane = view.root.findAllByType('AnimatedThumbnail')[1];
  const cell = view.root.findAllByType('AnimatedThumbnail')[2];
  viewWindow.value.offset = 300;
  viewport.value.size = 90;
  act(() => view.update(<HistoryGridLayer {...props} />));
  expect(view.root.findAllByType('AnimatedThumbnail')[2]).toBe(cell);
  expect(StyleSheet.flatten(cell.props.style)).toMatchObject({ width: 100, height: 100 });
  const clip = view.root.findAllByType('AnimatedThumbnail')[0];
  expect(StyleSheet.flatten(clip.props.style).transform).toEqual([{ translateY: 225 }]);
  expect(StyleSheet.flatten(plane.props.style).transform).toEqual([
    { translateY: -225 },
    { scale: 0.9 },
  ]);
  viewWindow.value.correction = -160;
  act(() => view.update(<HistoryGridLayer {...props} />));
  expect(StyleSheet.flatten(clip.props.style).transform).toEqual([{ translateY: 65 }]);
  expect(StyleSheet.flatten(plane.props.style).transform[0]).toEqual({ translateY: -225 });
  act(() => view.unmount());
});

test('换列等到当前可见缩略图已显示，解码失败显示占位，屏外预取不阻塞', () => {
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
  let view: ReturnType<typeof TestRenderer.create>;
  act(() => {
    view = TestRenderer.create(<HistoryGridLayer {...props} />);
  });
  const images = view.root.findAllByType(ExpoImage);
  expect(images.length).toBeGreaterThan(2);
  expect(images[0].props.transition).toBe(0);
  act(() => images[0].props.onDisplay());
  expect(markReady).not.toHaveBeenCalled();
  act(() => images[1].props.onError());
  expect(markReady).toHaveBeenCalledWith(7);
  act(() => view.unmount());
});

test('中途换目标保留底图；按合成后的可见比例决定命中，并在 300 毫秒内过渡', () => {
  expect(gridBlendAt({ columns: [3, 4, 6], from: [1, 0.6, 0], to: [1, 0.6, 1] }, 0).dominant).toBe(
    4
  );
  const halfway = gridBlendAt({ columns: [3, 4, 6], from: [1, 0.6, 0], to: [1, 0.6, 1] }, 0.5);
  expect(halfway.alpha[3]).toBe(1);
  expect(halfway.dominant).toBe(6);
  let result!: ReturnType<typeof useGridCrossfade>;
  function Harness() {
    result = useGridCrossfade(3);
    return null;
  }
  let view: ReturnType<typeof TestRenderer.create>;
  act(() => {
    view = TestRenderer.create(<Harness />);
  });
  act(() => result.selectLayer(4));
  const stale = result.revision;
  act(() => result.selectLayer(6));
  expect(result.columns).toEqual([3, 4, 6]);
  const [read, apply] = jest.mocked(useAnimatedReaction).mock.lastCall!;
  act(() => result.markReady(stale));
  expect(read()).toMatchObject({ columns: [3] });
  act(() => result.markReady(result.revision));
  expect(read()).toMatchObject({ active: 6 });
  act(() => apply(read(), null));
  expect(withTiming).toHaveBeenLastCalledWith(1, { duration: 300 }, expect.any(Function));
  act(() => view.unmount());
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

test('图片分类拖动真实分页容器，第二指加入时回到图片，松手才提交分类', () => {
  const routes = ['Text', 'Image', 'File'].map((key) => ({ key }));
  const renderScene = jest.fn(
    (_scene: Parameters<React.ComponentProps<typeof HistoryCategoryPager>['renderScene']>[0]) =>
      null
  );
  const onIndexChange = jest.fn();
  let view: ReturnType<typeof TestRenderer.create>;
  act(() => {
    view = TestRenderer.create(
      <HistoryCategoryPager
        navigationState={{ index: 1, routes }}
        initialWidth={320}
        nativeImageSwipe={false}
        onIndexChange={onIndexChange}
        renderTabBar={() => null}
        renderScene={renderScene}
      />
    );
  });
  expect(renderScene.mock.calls.map(([scene]) => scene.route.key)).toEqual([
    'Text',
    'Image',
    'File',
  ]);
  const [, [grid]] = renderScene.mock.calls;
  grid.dragImagePage(-75);
  expect(scrollTo).toHaveBeenLastCalledWith(expect.any(Function), 395, 0, false);
  const pager = view.root.findByType(Animated.ScrollView);
  grid.dragImagePage(-190);
  pager.props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: 510 } } });
  expect(onIndexChange).not.toHaveBeenCalled();
  grid.dragImagePage(50);
  expect(scrollTo).toHaveBeenLastCalledWith(expect.any(Function), 270, 0, false);
  grid.dragImagePage(0);
  expect(scrollTo).toHaveBeenLastCalledWith(expect.any(Function), 320, 0, false);
  act(() => grid.settleImagePage(0));
  expect(onIndexChange).not.toHaveBeenCalled();
  grid.dragImagePage(-190);
  const [readPosition] = jest.mocked(useAnimatedReaction).mock.lastCall!;
  let startOffset: unknown;
  jest.mocked(withTiming).mockImplementationOnce((target) => {
    startOffset = readPosition();
    return target;
  });
  // 模拟纵向快速滚动后 JS 仍在更新图片列表，松手吸附必须能立即启动。
  const busyJS = jest.spyOn(worklets, 'scheduleOnRN').mockImplementation(() => {});
  try {
    act(() => grid.settleImagePage(1));
  } finally {
    busyJS.mockRestore();
  }
  expect(startOffset).toBe(510);
  expect(onIndexChange).not.toHaveBeenCalled();
  const finishPage = jest.mocked(withTiming).mock.lastCall![2]!;
  jest.mocked(scrollTo).mockClear();
  // 松手后的迟到触点、以及上一轮原生滚动的回调，都不能再移动或取消分页。
  act(() => {
    grid.dragImagePage(75);
    pager.props.onScrollBeginDrag();
  });
  expect(scrollTo).not.toHaveBeenCalled();
  act(() => finishPage(true));
  expect(onIndexChange).toHaveBeenCalledWith(2);
  onIndexChange.mockClear();
  act(() =>
    view.update(
      <HistoryCategoryPager
        navigationState={{ index: 2, routes }}
        initialWidth={320}
        nativeImageSwipe={false}
        onIndexChange={onIndexChange}
        renderTabBar={() => null}
        renderScene={renderScene}
      />
    )
  );
  act(() => pager.props.onScrollBeginDrag());
  pager.props.onScrollEndDrag({
    nativeEvent: { contentOffset: { x: 0 }, targetContentOffset: { x: 0 } },
  });
  expect(onIndexChange).toHaveBeenCalledWith(0);
  onIndexChange.mockClear();
  act(() => pager.props.onScrollBeginDrag());
  act(() => pager.props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: 410 } } }));
  expect(withTiming).toHaveBeenLastCalledWith(320, { duration: 230 }, expect.any(Function));
  act(() => jest.mocked(withTiming).mock.lastCall![2]!(true));
  expect(scrollTo).toHaveBeenLastCalledWith(expect.any(Function), 320, 0, false);
  expect(onIndexChange).toHaveBeenCalledWith(1);
  act(() => view.unmount());
});
