import React, { act } from 'react';
import { mockHost } from '../helpers/renderer';
import TestRenderer from 'react-test-renderer';
import {
  AppState,
  ScrollView,
  Image,
  Platform,
  RefreshControl,
  StyleSheet,
  View,
} from 'react-native';
import { GestureDetector, State, type GestureTouchEvent } from 'react-native-gesture-handler';
import {
  scrollTo,
  useAnimatedReaction,
  useAnimatedStyle,
  withTiming,
} from 'react-native-reanimated';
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
import { GridThumbnailDisplay, HistoryImage } from '@/components/HistoryImageTile';
import { HistoryImageGrid, type HistoryGridScrollRef } from '@/components/HistoryImageGrid';
import { HistoryCategoryPager, useCategorySwipe } from '@/components/HistoryCategoryPager';
import { gridTouchSample, useHistoryGridTouch } from '@/components/useHistoryGridTouch';
import type { HistoryItem } from '@/types/clipboard';

jest.mock('@/components/useHistoryGridTouch', () => {
  const actual = jest.requireActual('@/components/useHistoryGridTouch');
  return { ...actual, useHistoryGridTouch: jest.fn(actual.useHistoryGridTouch) };
});
jest.mock('react-native-worklets', () => ({
  __esModule: true,
  scheduleOnUI: (callback: (...args: unknown[]) => void, ...args: unknown[]) => callback(...args),
  scheduleOnRN: (callback: (...args: unknown[]) => void, ...args: unknown[]) => callback(...args),
}));
jest.mock('react-native-gesture-handler', () => ({
  GestureDetector: 'GestureDetector',
  State: jest.requireActual('react-native-gesture-handler/lib/module/State').State,
  Gesture: jest.requireActual(
    'react-native-gesture-handler/lib/module/handlers/gestures/gestureObjects'
  ).GestureObjects,
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: {
    View: 'AnimatedThumbnail',
    Text: 'AnimatedCategoryLabel',
    ScrollView: 'NativeGridScroll',
    createAnimatedComponent: (component: unknown) => component,
  },
  useAnimatedScrollHandler: (handler: { onScroll: unknown }) => handler.onScroll,
  Easing: { out: (easing: unknown) => easing, cubic: jest.fn(), quad: jest.fn() },
  useAnimatedProps: (read: () => { contentOffset?: unknown }) => ({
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
  (dataName) => {
    const record = { ...item, dataName };
    const display = { report: jest.fn(), layerFade: false, play: true };
    let view!: TestRenderer.ReactTestRenderer;
    act(() => {
      view = TestRenderer.create(
        <GridThumbnailDisplay.Provider value={display}>
          <HistoryImage item={record} />
        </GridThumbnailDisplay.Provider>
      );
    });
    const thumbnail = view.root.findByType(ExpoImage);
    expect(thumbnail.props).toMatchObject({
      source: { uri: item.fileUri },
      autoplay: false,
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

function mockAnimation() {
  return {
    startAnimating: jest.fn().mockResolvedValue(undefined),
    stopAnimating: jest.fn().mockResolvedValue(undefined),
  };
}

test('更换附件时停止旧动图，旧回调不能使新附件提前就绪或播放', () => {
  const display = { report: jest.fn(), layerFade: true, play: true };
  const thumbnail = (fileUri: string) => (
    <GridThumbnailDisplay.Provider value={display}>
      <HistoryImage item={{ ...item, fileUri }} />
    </GridThumbnailDisplay.Provider>
  );
  const oldImage = mockAnimation();
  const newImage = mockAnimation();
  const gif = { source: { isAnimated: true } };
  let view!: TestRenderer.ReactTestRenderer;
  act(() => {
    view = TestRenderer.create(thumbnail('file:///old'), {
      createNodeMock: ({ props }: React.ReactElement<{ source: { uri: string } }>) =>
        props.source.uri === 'file:///old' ? oldImage : newImage,
    });
  });
  try {
    const previous = view.root.findByType(ExpoImage).props;
    act(() => {
      previous.onLoad(gif);
      previous.onDisplay();
    });
    act(() => view.update(thumbnail('file:///new')));
    expect(oldImage.stopAnimating).toHaveBeenCalledTimes(1);
    display.report.mockClear();
    act(() => previous.onDisplay());
    expect(display.report).not.toHaveBeenCalled();
    expect(oldImage.startAnimating).toHaveBeenCalledTimes(1);
    const current = view.root.findByType(ExpoImage).props;
    act(() => current.onDisplay());
    expect(display.report).toHaveBeenCalledWith(item.profileHash, 'file:///new', true);
    expect(newImage.startAnimating).not.toHaveBeenCalled();
    act(() => current.onLoad(gif));
    expect(newImage.startAnimating).toHaveBeenCalledTimes(1);
  } finally {
    act(() => view.unmount());
  }
  expect(newImage.stopAnimating).toHaveBeenCalledTimes(1);
});

test('屏外预载不播放，按可见行暂停和恢复，迟到的加载和显示事件使用最新位置', () => {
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
  let view!: TestRenderer.ReactTestRenderer;
  act(() => {
    view = TestRenderer.create(<HistoryGridLayer {...props} />, {
      createNodeMock: ({ props: image }: React.ReactElement<{ source?: { uri: string } }>) =>
        animations[data.findIndex((entry) => entry.fileUri === image.source?.uri)],
    });
  });
  const [read, apply] = jest.mocked(useAnimatedReaction).mock.lastCall!;
  const scroll = (offset: number) => {
    const previous = read();
    viewWindow.value.offset = offset;
    act(() => apply(read(), previous));
  };
  const images = view.root.findAllByType(ExpoImage);
  const gif = { source: { isAnimated: true } };
  const lateDisplay = images[1].props.onDisplay;
  const lateLoad = images[2].props.onLoad;
  try {
    expect(images[2].props.autoplay).toBe(false);
    act(() => {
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
    scroll(100);
    expect(animations[0].stopAnimating).toHaveBeenCalledTimes(1);
    act(() => {
      lateDisplay();
      lateLoad(gif);
    });
    expect(animations[1].startAnimating).not.toHaveBeenCalled();
    expect(animations[2].startAnimating).toHaveBeenCalledTimes(1);
    scroll(50);
    expect(animations[0].startAnimating).toHaveBeenCalledTimes(2);
    expect(animations[1].startAnimating).toHaveBeenCalledTimes(1);
    expect(animations[2].startAnimating).toHaveBeenCalledTimes(1);
    scroll(0);
    expect(animations[2].stopAnimating).toHaveBeenCalledTimes(1);
    const previous = read();
    const viewport = props.viewport.value;
    viewport.size = 200;
    act(() => apply(read(), previous));
    expect(animations[1].stopAnimating).toHaveBeenCalledTimes(1);
    expect(animations[0].stopAnimating).toHaveBeenCalledTimes(1);
    expect(animations[3].startAnimating).not.toHaveBeenCalled();
    expect(animations[3].stopAnimating).not.toHaveBeenCalled();
    expect(view.root.findAllByType(ExpoImage)[0]).toBe(images[0]);
  } finally {
    act(() => view.unmount());
  }
});

test('实际列宽连续变化时新旧动图使用独立视图，加载后不改变单图过渡', () => {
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
  let view!: TestRenderer.ReactTestRenderer;
  act(() => {
    view = TestRenderer.create(layer(300), {
      createNodeMock: ({ type }: React.ReactElement) =>
        type === ExpoImage ? controls[next++] : null,
    });
  });
  try {
    for (const [index, width] of [300, 400, 300].entries()) {
      act(() => view.update(layer(width)));
      const image = view.root.findByType(ExpoImage);
      expect(image.props.transition).toBe(300);
      act(() => image.props.onLoad({ source: { isAnimated: true } }));
      act(() => image.props.onDisplay());
      expect(image.props.transition).toBe(300);
      expect(controls[index].startAnimating).toHaveBeenCalledTimes(1);
    }
    expect(controls[0].stopAnimating).toHaveBeenCalledTimes(1);
    expect(controls[1].stopAnimating).toHaveBeenCalledTimes(1);
    expect(controls[2].stopAnimating).not.toHaveBeenCalled();
  } finally {
    act(() => view.unmount());
  }
});

test('换列等待就绪和交叉淡化时只有主图层播放，隐藏网格后全部暂停', () => {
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
  let view!: TestRenderer.ReactTestRenderer;
  act(() => {
    view = TestRenderer.create(grid(true), {
      createNodeMock: ({ type }: React.ReactElement) =>
        type === ExpoImage ? controls[next++] : null,
    });
  });
  const reactions = jest.mocked(useAnimatedReaction).mock.calls.slice();
  const display = (index: number) => {
    const image = view.root.findAllByType(ExpoImage)[index];
    act(() => {
      image.props.onLoad({ source: { isAnimated: true } });
      image.props.onDisplay();
    });
  };
  try {
    display(0);
    const changeColumns = reactions.find(([read]) => read() === 3)![1];
    act(() => changeColumns(2, 3));
    expect(view.root.findAllByType(ExpoImage)).toHaveLength(2);
    display(1);
    expect(controls[0].startAnimating).toHaveBeenCalledTimes(1);
    expect(controls[0].stopAnimating).not.toHaveBeenCalled();
    expect(controls[1].startAnimating).not.toHaveBeenCalled();
    const [request, fade] = reactions.find(([read]) =>
      Object.hasOwn(read() as object, 'revision')
    )!;
    act(() => fade(request(), null));
    const [range, update] = reactions.find(([read]) =>
      Object.hasOwn(read() as object, 'hitStart')
    )!;
    act(() => update(range(), null));
    expect(controls[0].stopAnimating).toHaveBeenCalledTimes(1);
    expect(controls[1].startAnimating).toHaveBeenCalledTimes(1);
    act(() => view.update(grid(false)));
    expect(controls[1].stopAnimating).toHaveBeenCalledTimes(1);
    act(() => view.update(grid(true)));
    expect(controls[0].startAnimating).toHaveBeenCalledTimes(1);
    expect(controls[1].startAnimating).toHaveBeenCalledTimes(2);
  } finally {
    act(() => view.unmount());
  }
});

test('图片分类保持焦点时退后台暂停，后台加载完成的动图只在回到前台后启动', () => {
  AppState.currentState = 'active';
  const controls = [mockAnimation(), mockAnimation()];
  const listener = jest.mocked(AppState.addEventListener);
  listener.mockClear();
  let next = 0;
  let view!: TestRenderer.ReactTestRenderer;
  act(() => {
    view = TestRenderer.create(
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
      />,
      {
        createNodeMock: ({ type }: React.ReactElement) =>
          type === ExpoImage ? controls[next++] : null,
      }
    );
  });
  const change = (state: 'active' | 'background') => {
    AppState.currentState = state;
    act(() => listener.mock.calls.find(([event]) => event === 'change')?.[1](state));
  };
  const display = (index: number) => {
    const image = view.root.findAllByType(ExpoImage)[index];
    act(() => {
      image.props.onLoad({ source: { isAnimated: true } });
      image.props.onDisplay();
    });
  };
  try {
    display(0);
    change('background');
    expect(controls[0].stopAnimating).toHaveBeenCalledTimes(1);
    display(1);
    expect(controls[1].startAnimating).not.toHaveBeenCalled();
    change('active');
    expect(controls[0].startAnimating).toHaveBeenCalledTimes(2);
    expect(controls[1].startAnimating).toHaveBeenCalledTimes(1);
  } finally {
    AppState.currentState = 'active';
    act(() => view.unmount());
  }
});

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
  let view!: TestRenderer.ReactTestRenderer;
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
    blockPageSwipe: jest.fn(),
    scrollBy: jest.fn(),
    remainingHold: jest.fn(),
    armRemainingHold: jest.fn(),
  };
  let controller!: ReturnType<typeof useHistoryGridTouch>;
  function Harness() {
    controller = useHistoryGridTouch(actions);
    return null;
  }
  let view!: TestRenderer.ReactTestRenderer;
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
  expect(controller.owned.value).toBe(true);
  handlers.onTouchesDown!(event([a, b]), manager);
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
  expect(controller.owned.value).toBe(false);
  handlers.onTouchesDown!(event([a]), manager);
  handlers.onTouchesDown!(event([a, b]), manager);
  handlers.onTouchesCancelled!(event([a, b], [a, b]), manager);
  expect(controller.owned.value).toBe(false);
  expect(actions.endPinch).toHaveBeenCalledTimes(2);
  handlers.onTouchesDown!(event([a]), manager);
  handlers.onTouchesMove!(event([point(0, 170)]), manager);
  handlers.onTouchesCancelled!(event([point(0, 170)], [point(0, 170)]), manager);
  handlers.onTouchesDown!(event([point(0, 10)]), manager);
  handlers.onTouchesMove!(event([point(0, 48)]), manager);
  const release = point(0, 55);
  handlers.onTouchesUp!(event([release], [release]), manager);
  expect(controller.owned.value).toBe(false);
  handlers.onTouchesDown!(event([a]), manager);
  controller.consumeHold();
  expect(actions.blockPageSwipe).toHaveBeenCalled();
  handlers.onTouchesMove!(event([point(0, 170)]), manager);
  handlers.onTouchesUp!(event([point(0, 170)], [point(0, 170)]), manager);
  act(() => view.unmount());
});

test('图片分类把长按和点按绑定到同一视口，长按选中图片后不触发翻页或预览', () => {
  const select = jest.fn();
  const preview = jest.fn();
  const changePage = jest.fn();
  let view!: TestRenderer.ReactTestRenderer;
  act(() => {
    view = TestRenderer.create(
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
  });
  const [pager, viewport] = view.root.findAllByType(GestureDetector);
  const pan = pager.props.gesture.handlers;
  const composition = viewport.props.gesture;
  composition.prepare();
  const [, hold, tap] = composition.toGestureArray();
  expect(tap.config.requireToFail).toContain(hold);
  const point = { x: 30, y: 30, absoluteX: 130, absoluteY: 100 };
  const down = { allTouches: [point] };
  const manager = { fail: jest.fn(), activate: jest.fn() };
  pan.onTouchesDown(down);
  hold.handlers.onTouchesDown(down, manager);
  expect(manager.fail).not.toHaveBeenCalled();
  hold.handlers.onStart();
  pan.onTouchesMove({ allTouches: [{ ...point, absoluteX: 40 }] }, manager);
  expect(manager.activate).not.toHaveBeenCalled();
  expect(select).toHaveBeenCalledWith(item);
  expect(preview).not.toHaveBeenCalled();
  expect(changePage).not.toHaveBeenCalled();
  act(() => view.unmount());
});

test('视觉图层与点击区域同属原生滚动内容', () => {
  const activeListRef = React.createRef<HistoryGridScrollRef>();
  const scrollTo = jest.fn();
  let view!: TestRenderer.ReactTestRenderer;
  act(() => {
    view = TestRenderer.create(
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
      />,
      { createNodeMock: ({ type }) => (type === 'NativeGridScroll' ? { scrollTo } : null) }
    );
  });
  const content = view.root.findByType(mockHost('NativeGridScroll'));
  expect(content.findAllByType(HistoryGridLayer)).toHaveLength(1);
  expect(content.findByProps({ testID: 'hit-target' })).toBeDefined();
  activeListRef.current!.scrollToOffset({ offset: 120, animated: true });
  expect(scrollTo).toHaveBeenCalledWith({ y: 120, animated: true });
  act(() => view.unmount());
});

test('Android 启用下拉刷新时，位置更新直接绑定到内层滚动容器', () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'android');
  let view!: TestRenderer.ReactTestRenderer;
  try {
    act(() => {
      view = TestRenderer.create(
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
    blockPageSwipe: jest.fn(),
    scrollBy: jest.fn(),
    remainingHold: jest.fn(),
    armRemainingHold: () => -1,
  };
  let touch!: ReturnType<typeof useHistoryGridTouch>['touch'];
  function Harness() {
    touch = useHistoryGridTouch(actions).touch;
    return null;
  }
  let view!: TestRenderer.ReactTestRenderer;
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
  touch.handlers.onTouchesUp!(event(pts(500, 140), [pts(500, 140)[1]]), manager);
  touch.handlers.onTouchesMove!(event([pts(465)[0]]), manager);
  expect(actions.scrollBy).toHaveBeenCalledWith(35);
  act(() => view.unmount());
});

test('iOS 网格在底栏上方露出末行后，原列数松手仍停留在末行', () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'ios');
  const animationFrame = jest.spyOn(global, 'requestAnimationFrame').mockImplementation(() => 1);
  const records = Array.from({ length: 30 }, (_, i) => ({ ...item, profileHash: String(i) }));
  let view!: TestRenderer.ReactTestRenderer;
  try {
    act(() => {
      view = TestRenderer.create(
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
    });
    const scroll = view.root.findByType(mockHost('NativeGridScroll'));
    const frame = view.root.findByType(View);
    frame.props.onLayout({ nativeEvent: { layout: { width: 300, height: 500 } } });
    scroll.props.onContentSizeChange(300, 1000);
    const safeArea = view.root.findByType(mockHost('NativeSafeArea'));
    expect(StyleSheet.flatten(safeArea.props.style)).toMatchObject(StyleSheet.absoluteFill);
    safeArea.props.onLayout({ nativeEvent: { layout: { height: 420 } } });
    const actions = jest.mocked(useHistoryGridTouch).mock.lastCall![0];
    scroll.props.onScroll({ contentOffset: { y: 580 } });
    act(() => {
      actions.beginPinch(60, 180, 100);
      actions.endPinch();
    });
    const finish = jest.mocked(withTiming).mock.lastCall![2]!;
    act(() => finish(true));
    expect(scroll.props.animatedProps.contentOffset.y).toBe(580);
  } finally {
    animationFrame.mockRestore();
    act(() => view?.unmount());
    platform.restore();
  }
});

test('双指移动和吸附期间不驱动原生滚动，吸附结束只对齐一次', () => {
  const records = Array.from({ length: 96 }, (_, index) => ({
    ...item,
    profileHash: String(index),
  }));
  jest.mocked(useAnimatedReaction).mockClear();
  jest.mocked(scrollTo).mockClear();
  let view!: TestRenderer.ReactTestRenderer;
  act(() => {
    view = TestRenderer.create(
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
  });
  const scroll = view.root.findByType(mockHost('NativeGridScroll'));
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

test.each([
  [125, 3],
  [84, 3],
  [132, 3],
  [145, 2],
  [24, 5],
  [75, 4],
])('起始三列、双指间距从 100 变到 %i 时松手吸附到 %i 列', (distance, columns) => {
  let view!: TestRenderer.ReactTestRenderer;
  act(() => {
    view = TestRenderer.create(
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
  });
  const actions = jest.mocked(useHistoryGridTouch).mock.lastCall![0];
  const frame = jest.spyOn(global, 'requestAnimationFrame').mockImplementation(() => 1);
  try {
    act(() => {
      actions.beginPinch(60, 180, 100);
      actions.movePinch(distance);
      actions.endPinch();
    });
    expect(jest.mocked(withTiming).mock.lastCall![0]).toBe(columns);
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
  let view!: TestRenderer.ReactTestRenderer;
  act(() => {
    view = TestRenderer.create(<HistoryGridLayer {...props} />);
  });
  const plane = view.root.findAllByType(mockHost('AnimatedThumbnail'))[1];
  const cell = view.root.findAllByType(mockHost('AnimatedThumbnail'))[2];
  viewWindow.value.offset = 300;
  viewport.value.size = 90;
  act(() => view.update(<HistoryGridLayer {...props} />));
  expect(view.root.findAllByType(mockHost('AnimatedThumbnail'))[2]).toBe(cell);
  expect(StyleSheet.flatten(cell.props.style)).toMatchObject({ width: 100, height: 100 });
  const clip = view.root.findAllByType(mockHost('AnimatedThumbnail'))[0];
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
  let view!: TestRenderer.ReactTestRenderer;
  act(() => {
    view = TestRenderer.create(<HistoryGridLayer {...props} />);
  });
  const images = view.root.findAllByType(ExpoImage);
  expect(images.length).toBeGreaterThan(2);
  expect(images[0].props.transition).toBe(0);
  const windowRead = jest.fn(() => ({ offset: 0, height: 100, lead: 0, correction: 0 }));
  Object.defineProperty(props.viewWindow, 'value', { get: windowRead });
  act(() => images[0].props.onDisplay());
  expect(windowRead).not.toHaveBeenCalled();
  expect(markReady).not.toHaveBeenCalled();
  act(() => images[1].props.onError());
  expect(windowRead).toHaveBeenCalledTimes(1);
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
  let view!: TestRenderer.ReactTestRenderer;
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

function animatedTranslate(node: TestRenderer.ReactTestInstance) {
  const style = node.props.style[node.props.style.length - 1];
  const hook = jest.mocked(useAnimatedStyle);
  const call = hook.mock.results.findIndex((result) => result.value === style);
  return () =>
    (hook.mock.calls[call][0]() as { transform: { translateX: number }[] }).transform[0].translateX;
}

test('历史分类指示条的层级限制在分类栏内，不覆盖分词面板', () => {
  let view!: TestRenderer.ReactTestRenderer;
  act(() => {
    view = TestRenderer.create(
      <HistoryCategoryPager
        navigationState={{ index: 0, routes: [{ key: 'All' }, { key: 'Text' }] }}
        initialWidth={320}
        nativePaging
        onIndexChange={jest.fn()}
        renderScene={() => null}
      />
    );
  });
  const tabs = view.root.findByProps({ role: 'tablist' });
  expect(StyleSheet.flatten(tabs.props.style).isolation).toBe('isolate');
  act(() => view.unmount());
});

test('图片页横拖途中加入第二指时立即回正，短拖松手在 UI 线程回弹', () => {
  const routes = ['Text', 'Image', 'File'].map((key) => ({ key }));
  const selected = jest.fn();
  let canPressImage!: () => boolean;
  function ImageScene() {
    canPressImage = useCategorySwipe()!.canPressImage;
    return null;
  }
  let view!: TestRenderer.ReactTestRenderer;
  act(() => {
    view = TestRenderer.create(
      <HistoryCategoryPager
        navigationState={{ index: 1, routes }}
        initialWidth={320}
        nativePaging={false}
        onIndexChange={selected}
        renderScene={({ route }) => (route.key === 'Image' ? <ImageScene /> : null)}
      />
    );
  });
  const pan = view.root.findAllByType(GestureDetector)[0].props.gesture.handlers;
  const a = { id: 0, absoluteX: 150, absoluteY: 180 },
    b = { ...a, id: 1 };
  const stripX = animatedTranslate(view.root.findAllByType(mockHost('AnimatedThumbnail'))[1]);
  jest.mocked(scrollTo).mockClear();
  expect(canPressImage()).toBe(true);
  const manager = { activate: jest.fn(), fail: jest.fn() };
  const lower = { ...a, absoluteY: a.absoluteY + 70 };
  pan.onTouchesDown({ allTouches: [a] });
  pan.onTouchesMove({ allTouches: [lower] }, manager);
  expect(manager.fail).not.toHaveBeenCalled();
  expect(manager.activate).not.toHaveBeenCalled();
  pan.onTouchesDown({ allTouches: [lower, b] });
  pan.onTouchesUp({ allTouches: [lower, b], changedTouches: [b] });
  pan.onTouchesMove({ allTouches: [{ ...lower, absoluteX: lower.absoluteX - 40 }] }, manager);
  expect(manager.activate).toHaveBeenCalledTimes(1);
  pan.onFinalize();
  pan.onTouchesDown({ allTouches: [a] });
  pan.onTouchesDown({ allTouches: [a, b] });
  pan.onTouchesUp({ allTouches: [a, b], changedTouches: [b] });
  pan.onTouchesMove(
    { allTouches: [{ ...a, absoluteX: a.absoluteX + 40 }], state: State.ACTIVE },
    manager
  );
  expect(manager.activate).toHaveBeenCalledTimes(1);
  pan.onTouchesDown({ allTouches: [a, b] });
  pan.onTouchesUp({ allTouches: [a, b], changedTouches: [b] });
  const diagonal = { ...a, absoluteX: a.absoluteX - 48, absoluteY: a.absoluteY + 44 };
  pan.onTouchesMove({ allTouches: [diagonal] }, manager);
  pan.onUpdate({ ...diagonal, numberOfPointers: 1 });
  pan.onUpdate({ ...a, absoluteX: a.absoluteX - 120, numberOfPointers: 1 });
  expect(manager.activate).toHaveBeenCalledTimes(1);
  expect(stripX()).toBe(-320);
  pan.onFinalize();
  pan.onTouchesDown({ allTouches: [a] });
  pan.onUpdate({ absoluteX: 80, absoluteY: a.absoluteY, numberOfPointers: 1 });
  expect(canPressImage()).toBe(false);
  act(() => pan.onTouchesDown({ allTouches: [a, b] }));
  expect(scrollTo).not.toHaveBeenCalled();
  expect(stripX()).toBe(-320);
  pan.onUpdate({ absoluteX: 45, numberOfPointers: 2 });
  pan.onTouchesUp({ allTouches: [a, b], changedTouches: [b] });
  pan.onUpdate({ absoluteX: 132, absoluteY: 180, numberOfPointers: 1 });
  act(() => pan.onEnd({ absoluteX: 132 }, true));
  expect(view.root.findByProps({ imageActive: true })).toBeTruthy();
  expect(canPressImage()).toBe(false);
  pan.onTouchesDown({ allTouches: [a] });
  pan.onUpdate({ absoluteX: 168, absoluteY: a.absoluteY, numberOfPointers: 1 });
  const busyJS = jest.spyOn(worklets, 'scheduleOnRN').mockImplementation(() => {});
  try {
    act(() => pan.onEnd({ absoluteX: 168 }, true));
  } finally {
    busyJS.mockRestore();
  }
  expect(withTiming).toHaveBeenLastCalledWith(
    320,
    { duration: 230, easing: expect.any(Function) },
    expect.any(Function)
  );
  act(() => view.unmount());
});

test('连续三次横滑从全部到文件，文件的两侧仍是图片和收藏', () => {
  const routes = ['All', 'Text', 'Image', 'File', 'Favorites'].map((key) => ({ key }));
  const selected = jest.fn();
  let view!: TestRenderer.ReactTestRenderer;
  act(() => {
    view = TestRenderer.create(
      <HistoryCategoryPager
        navigationState={{ index: 0, routes }}
        initialWidth={320}
        nativePaging={false}
        onIndexChange={selected}
        renderScene={() => null}
      />
    );
  });
  const [marker, strip] = view.root.findAllByType(mockHost('AnimatedThumbnail'));
  const indicatorX = animatedTranslate(marker);
  const stripX = animatedTranslate(strip);
  expect(indicatorX()).toBe(0);
  const swipe = (dx: number) => {
    const start = indicatorX();
    const pan = view.root.findAllByType(GestureDetector)[0].props.gesture.handlers;
    const point = { id: 0, absoluteX: 160, absoluteY: 160, x: 160, y: 160 };
    const end = { ...point, absoluteX: 160 + dx, x: 160 + dx };
    act(() => {
      pan.onTouchesDown({ allTouches: [point], changedTouches: [point] });
      pan.onUpdate({ absoluteX: end.absoluteX, absoluteY: end.absoluteY, numberOfPointers: 1 });
      expect(indicatorX()).toBeCloseTo(start - dx / routes.length);
      expect(stripX()).toBeCloseTo(-indicatorX() * routes.length);
      pan.onEnd({ absoluteX: end.absoluteX }, true);
      pan.onFinalize();
    });
    return jest.mocked(withTiming).mock.lastCall!;
  };
  const first = swipe(-110);
  const pages = () => strip.props.children;
  expect(
    pages().every(
      (scene: React.ReactElement<{ pointerEvents?: string }>) =>
        scene.props.pointerEvents === 'none'
    )
  ).toBe(true);
  const second = swipe(-110);
  const third = swipe(-110);
  expect([first[0], second[0], third[0]]).toEqual([320, 640, 960]);
  act(() => {
    third[2]!(true);
    second[2]!(true);
    first[2]!(true);
  });
  expect(selected.mock.calls).toEqual([[3]]);
  expect(indicatorX()).toBe(192);
  expect(view.root.findAllByType(mockHost('AnimatedThumbnail'))[0]).toBe(marker);
  const favorite = swipe(-110);
  expect(favorite[0]).toBe(1280);
  act(() => favorite[2]!(true));
  const file = swipe(110);
  act(() => file[2]!(true));
  const image = swipe(110);
  expect(image[0]).toBe(640);
  act(() => view.unmount());
});

test('原生辅助滑动接管时忽略上次惯性的结束事件', () => {
  const selected = jest.fn();
  const routes = ['All', 'Text', 'Image', 'File'].map((key) => ({ key }));
  let view!: TestRenderer.ReactTestRenderer;
  act(() => {
    view = TestRenderer.create(
      <HistoryCategoryPager
        navigationState={{ index: 0, routes }}
        initialWidth={320}
        nativePaging
        onIndexChange={selected}
        renderScene={() => null}
      />
    );
  });
  const scroll = view.root.findByType(ScrollView);
  const nativeOffsetChanged = jest.mocked(useAnimatedReaction).mock.lastCall![1];
  act(() => nativeOffsetChanged({ x: 640, width: 640 }, { x: 640, width: 320 }));
  expect(selected).not.toHaveBeenCalled();
  act(() => nativeOffsetChanged({ x: 320, width: 320 }, { x: 275, width: 320 }));
  expect(selected).toHaveBeenLastCalledWith(1);
  selected.mockClear();
  expect(scroll.props.scrollEnabled).toBe(true);
  act(() => {
    scroll.props.onScrollBeginDrag();
    scroll.props.onScrollEndDrag({
      nativeEvent: { contentOffset: { x: 280 }, velocity: { x: 1 } },
    });
    scroll.props.onScrollBeginDrag();
    scroll.props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: 320 } } });
  });
  expect(selected).not.toHaveBeenCalled();
  act(() => {
    scroll.props.onScrollEndDrag({
      nativeEvent: { contentOffset: { x: 620 }, velocity: { x: 1 } },
    });
    scroll.props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: 640 } } });
  });
  expect(selected).toHaveBeenCalledWith(2);
  act(() => {
    scroll.props.onScrollBeginDrag();
    scroll.props.onScrollEndDrag({
      nativeEvent: { contentOffset: { x: 590 }, velocity: { x: 1 } },
    });
    view.root.findByProps({ route: routes[3], index: 3 }).props.onPress();
    scroll.props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: 320 } } });
  });
  expect(selected).toHaveBeenLastCalledWith(3);
  act(() => view.unmount());
});

test('在图片分类关闭读屏时原生偏移归零，页面保留图片分类', () => {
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
  let view!: TestRenderer.ReactTestRenderer;
  act(() => {
    view = TestRenderer.create(pager(true));
  });
  jest.mocked(scrollTo).mockClear();
  act(() => view.update(pager(false)));
  expect(scrollTo).toHaveBeenCalledWith(expect.anything(), 0, 0, false);
  expect(animatedTranslate(view.root.findAllByType(mockHost('AnimatedThumbnail'))[1])()).toBe(-640);
  expect(selected).toHaveBeenLastCalledWith(2);
  act(() => view.unmount());
});
