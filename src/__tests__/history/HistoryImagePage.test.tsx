import React, { act } from 'react';
import { mockHost } from '../helpers/renderer';
import TestRenderer from 'react-test-renderer';
import { Image, PixelRatio, Platform, StyleSheet } from 'react-native';
import 'react-native-gesture-handler/jestSetup';
import {
  GestureDetector,
  GestureHandlerRootView,
  GestureStateManager,
  type GestureTouchEvent,
  type PanGesture,
  type PinchGesture,
  type TapGesture,
} from 'react-native-gesture-handler';
import { createGestureController } from 'react-native-gesture-handler/jest-utils';
import { HistoryImagePage } from '@/components/HistoryImagePage';
import { useHistoryImagePager, type ImagePageGestures } from '@/components/useHistoryImagePager';
import type { HistoryItem } from '@/types/clipboard';

jest.mock('react-native-worklets', () => ({
  scheduleOnRN: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
  scheduleOnUI: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
}));
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: { View: 'AnimatedView', createAnimatedComponent: (component: unknown) => component },
  isSharedValue: () => false,
  useComposedEventHandler: jest.fn(),
  useAnimatedStyle: jest.fn(),
  useAnimatedReaction: jest.fn(),
  useAnimatedScrollHandler: jest.fn(),
  useAnimatedRef: () => jest.requireActual('react').useRef(null),
  scrollTo: jest.fn(),
  useSharedValue: (value: unknown) => jest.requireActual('react').useRef({ value }).current,
  useDerivedValue: (read: () => unknown) => ({
    get value() {
      return read();
    },
  }),
  cancelAnimation: jest.fn(),
  withTiming: (target: number) => target,
  clamp: (value: number, low: number, high: number) => Math.max(low, Math.min(high, value)),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Icon' }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));

const pageKeys = ['a', 'b', 'c', 'd'];
const width = 400;

function renderPage(item: HistoryItem, pageIndex: number, gestures: ImagePageGestures) {
  const shared = { value: 0 } as React.ComponentProps<typeof HistoryImagePage>['turns'];
  return (
    <HistoryImagePage
      item={item}
      width={width}
      height={800}
      pageIndex={pageIndex}
      gestures={gestures}
      source={{ value: null } as React.ComponentProps<typeof HistoryImagePage>['source']}
      turns={shared}
      progress={shared}
      dismissY={shared}
      thumbnailTurns={shared}
      onClose={jest.fn()}
      onError={jest.fn()}
      onToggleControls={jest.fn()}
    />
  );
}

function mountPager(keys: string[], touched: string, fileUri?: string) {
  let pager!: ReturnType<typeof useHistoryImagePager>;
  const scroll = jest.fn();
  function Harness({ keys }: { keys: string[] }) {
    const images = React.useMemo(
      () => keys.map((profileHash) => ({ profileHash, fileUri }) as HistoryItem),
      [keys, fileUri]
    );
    pager = useHistoryImagePager(images, touched, width);
    const pageIndex = keys.indexOf(touched);
    const gestures = {
      ...pager.pageGestures,
      scrollPager: (...args: Parameters<ImagePageGestures['scrollPager']>) => {
        scroll(...args);
        pager.pageGestures.scrollPager(...args);
      },
    };
    return (
      <GestureHandlerRootView>
        {renderPage(images[pageIndex], pageIndex, gestures)}
      </GestureHandlerRootView>
    );
  }
  let view!: TestRenderer.ReactTestRenderer;
  act(() => {
    view = TestRenderer.create(<Harness keys={keys} />);
  });
  pager.onContentSizeChange(keys.length * width);
  const composition = () => view.root.findByType(GestureDetector).props.gesture;
  const movement = () => composition().gestures[1].gestures as [PinchGesture, PanGesture];
  const pan = createGestureController(movement()[1]);
  const down = (gesture: PanGesture | PinchGesture, numberOfTouches: number) => {
    gesture.config.onTouchesDown?.({
      handlerTag: gesture.handlerTag,
      numberOfTouches,
    } as GestureTouchEvent);
  };
  return {
    view,
    scroll,
    close: view.root.findByType(HistoryImagePage).props.onClose,
    toggle: view.root.findByType(HistoryImagePage).props.onToggleControls,
    gestures: pager.pageGestures,
    composition,
    movement,
    failBeforeActivation() {
      pan.begin();
      down(movement()[1], 1);
      pan.fail();
    },
    start() {
      pan.begin();
      down(movement()[1], 1);
      pan.activate();
    },
    isSettled: () => pager.isCurrentPageSettled(),
    pinchFail() {
      const fail = jest.spyOn(GestureStateManager, 'fail').mockImplementation(() => {});
      try {
        down(movement()[0], 2);
        return fail.mock.calls.map(([tag]) => tag);
      } finally {
        fail.mockRestore();
      }
    },
    secondFinger() {
      down(movement()[1], 2);
    },
    move(dx: number, dy = 0) {
      pan.update({ translationX: dx, translationY: dy });
    },
    release(dx: number, velocityX: number, success = true, dy = 0) {
      const event = { translationX: dx, translationY: dy, velocityX, velocityY: 0 };
      if (success) {
        pan.end(event);
      } else {
        pan.cancel(event);
      }
    },
    update(next: string[]) {
      act(() => view.update(<Harness keys={next} />));
    },
    layout(count: number) {
      pager.onContentSizeChange(count * width);
    },
    unmount() {
      act(() => view.unmount());
    },
  };
}

function dragDuringSnap(
  touched: number,
  selected: number | null,
  offset: number,
  dx: number,
  velocity: number,
  success = true
) {
  const page = mountPager(pageKeys, pageKeys[touched]);
  page.gestures.scrollX.value = offset;
  page.gestures.snapTarget.value =
    selected === null ? null : { offset: selected * width, hash: pageKeys[selected] };
  page.start();
  page.move(dx);
  page.release(dx, velocity, success);
  page.unmount();
  return page.scroll.mock.calls;
}

test.each([
  [0, 1, 80, -36, -900, 2],
  [1, 1, 80, -36, -900, 2],
  [2, 1, 730, 36, 900, 0],
  [0, 1, 80, 36, 900, 0],
  [0, 1, 80, -20, -100, 1],
  [2, 3, 950, -70, -900, 3],
  [1, 0, 240, 70, 900, 0],
  [1, 1, 400, -130, -100, 2],
])(
  '触摸第 %i 页，上次目标 %i、偏移 %i，拖动 %i、速度 %i 后落到第 %i 页',
  (touched, selected, offset, dx, velocity, expected) => {
    const commands = dragDuringSnap(touched, selected, offset, dx, velocity);
    expect(commands[0][0]).toBe(offset - dx);
    expect(commands.at(-1)).toEqual([expected * width, offset - dx, pageKeys[expected]]);
  }
);

test('双击优先于单击，捏合和拖动同时识别并阻止原生翻页', () => {
  const page = mountPager(pageKeys, 'b');
  const gesture = page.composition();
  expect(gesture.type).toBe('RaceGesture');
  const [taps, movement] = gesture.gestures;
  expect(taps.type).toBe('ExclusiveGesture');
  const [doubleTap, tap] = taps.gestures as [TapGesture, TapGesture];
  expect(doubleTap.config.numberOfTaps).toBe(2);
  const single = createGestureController(tap);
  single.begin();
  single.activate();
  single.cancel();
  expect(page.toggle).not.toHaveBeenCalled();
  single.begin();
  single.activate();
  single.end();
  expect(page.toggle).toHaveBeenCalledTimes(1);
  expect(movement.type).toBe('SimultaneousGesture');
  const [pinch, pan] = movement.gestures as [PinchGesture, PanGesture];
  expect(pinch.config.block).toBe(page.gestures.pager);
  expect(pan.config.block).toBe(page.gestures.pager);
  page.unmount();
});

test('翻页途中未对齐的图片拒绝捏合，取消后释放翻页手势', () => {
  const page = mountPager(pageKeys, 'b', 'file:///b.png');
  page.start();
  page.move(-125);
  expect(page.pinchFail()).toEqual([page.movement()[0].handlerTag]);
  page.release(-125, -900, false);
  expect(page.gestures.pagingOwner.value).toBeNull();
  expect(page.gestures.snapTarget.value?.hash).toBe('b');
  page.unmount();
});

test('未激活的拖动失败和纵拖被取消均不退出，下一次松手仍可退出', () => {
  const page = mountPager(pageKeys, 'b');
  page.failBeforeActivation();
  page.start();
  page.move(0, 100);
  page.release(0, 0, false, 100);
  expect(page.close).not.toHaveBeenCalled();
  expect(page.scroll).not.toHaveBeenCalled();
  page.start();
  page.release(0, 0, true, 100);
  expect(page.close).toHaveBeenCalledTimes(1);
  page.unmount();
});

test('接管翻页后被取消，回到上次选定的图片', () => {
  const commands = dragDuringSnap(0, 1, 80, -130, -1000, false);
  expect(commands.at(-1)?.[2]).toBe('b');
});

test('列表移除相邻页后，松手从已对齐的实际位置结算', () => {
  const page = mountPager(pageKeys, 'b');
  page.start();
  page.move(-40);
  page.update(['a', 'b', 'd']);
  page.layout(3);
  expect(page.gestures.scrollX.value).toBe(400);
  page.release(-40, -60);
  expect(page.scroll.mock.calls).toEqual([[440, 400, null]]);
  page.unmount();
});

test('在已停稳的第一页继续向外拖动时不发送原生拖动指令', () => {
  const commands = dragDuringSnap(0, null, 0, 140, 900);
  expect(commands).toHaveLength(0);
});

test('首图被删除且新布局尚未完成，按已显示的图片继续翻页', () => {
  const page = mountPager(['x', ...pageKeys], 'b');
  page.update(pageKeys);
  page.start();
  page.move(-120);
  page.layout(4);
  page.move(-130);
  page.release(-130, -900);
  expect(page.scroll.mock.calls.slice(-2)).toEqual([
    [530, 520, null],
    [800, 530, 'c'],
  ]);
  page.unmount();
});

test('第一页向外拖动时插入新首图，后续只移动手指新增的距离', () => {
  const page = mountPager(pageKeys, 'a');
  page.start();
  page.move(100);
  page.update(['x', ...pageKeys]);
  page.layout(5);
  page.move(101);
  expect(page.scroll).toHaveBeenLastCalledWith(399, 400, null);
  page.unmount();
});

test('纵拖退出大图预览，第二指接管时取消返回且不翻页', () => {
  const page = mountPager(pageKeys, 'b');
  page.start();
  page.move(0, 100);
  page.secondFinger();
  page.release(0, 0, true, 100);
  expect(page.close).not.toHaveBeenCalled();
  page.start();
  page.move(0, 100);
  page.release(0, 0, true, 100);
  expect(page.close).toHaveBeenCalledTimes(1);
  expect(page.scroll).not.toHaveBeenCalled();
  page.unmount();
});

test('中断翻页并拖回原图后，第二指可以就地接管', () => {
  const page = mountPager(pageKeys, 'a');
  page.gestures.scrollX.value = 250;
  page.gestures.visibleKey.value = 'b';
  page.gestures.snapTarget.value = { offset: width, hash: 'b' };
  page.start();
  page.move(250);
  page.secondFinger();
  page.release(250, 0);
  expect(page.gestures.scrollX.value).toBe(0);
  expect(page.gestures.snapTarget.value).toBeNull();
  page.unmount();
});

test.each([
  [-75, -100, 'c'],
  [-74, -100, 'b'],
  [75, 100, 'a'],
  [-10, -451, 'c'],
  [-9, -900, 'b'],
  [-10, -450, 'b'],
  [-10, 900, 'b'],
])('屏宽 400、位移 %i、松手速度 %i 时选中 %s', (dx, velocity, expected) => {
  const commands = dragDuringSnap(1, null, width, dx, velocity);
  expect(commands.at(-1)?.[2]).toBe(expected);
});

test.each(['android', 'ios'] as const)(
  '%s 从加载回调测量小图时，首个可见帧使用原图尺寸',
  async (os) => {
    const oldPlatform = Platform.OS;
    Platform.OS = os;
    const probe = jest
      .spyOn(Image, 'getSize')
      .mockImplementation(() => Promise.reject(new Error('no metadata')));
    let view!: TestRenderer.ReactTestRenderer;
    try {
      view = mountPager(['small'], 'small', 'file:///small.png').view;
      await act(async () => {
        await Promise.resolve();
      });
      const image = () => view.root.findByType(Image);
      expect(StyleSheet.flatten(image().props.style).opacity).toBe(0);
      const size = { width: 180, height: 90 };
      act(() => image().props.onLoad({ nativeEvent: { source: size } }));
      const frame = view.root.findAllByType(mockHost('AnimatedView')).at(-1)!;
      expect(StyleSheet.flatten(frame.props.style)).toMatchObject({
        width: size.width / PixelRatio.get(),
        height: size.height / PixelRatio.get(),
      });
      expect(StyleSheet.flatten(image().props.style).opacity ?? 1).toBe(1);
      if (os === 'android') {
        expect(probe).not.toHaveBeenCalled();
      }
    } finally {
      if (view) {
        act(() => view.unmount());
      }
      probe.mockRestore();
      Platform.OS = oldPlatform;
    }
  }
);

test('边界外的拖动不能翻到中途插入的新首图', () => {
  const page = mountPager(pageKeys, 'a');
  page.start();
  page.move(100);
  page.update(['x', ...pageKeys]);
  page.layout(5);
  page.release(100, 900);
  expect(page.gestures.snapTarget.value).toBeNull();
  expect(page.gestures.scrollX.value).toBe(width);
  page.unmount();
});

test('连续翻页目标在拖动中被删除，从保留的图计算后续滑动', () => {
  const page = mountPager(pageKeys, 'a');
  page.gestures.scrollX.value = 80;
  page.gestures.snapTarget.value = { offset: width, hash: 'b' };
  page.start();
  page.move(-20);
  page.update(['a', 'c', 'd']);
  page.layout(3);
  page.move(-120);
  page.release(-120, -100);
  expect(page.gestures.snapTarget.value).toEqual({ offset: width, hash: 'c' });
  page.unmount();
});

test('手指在新布局提交之前松开时，仍按显示顺序选图', () => {
  const page = mountPager(pageKeys, 'b');
  page.start();
  page.move(-120);
  page.update(['a', 'b', 'x', 'c', 'd']);
  page.release(-120, -100);
  expect(page.gestures.snapTarget.value?.hash).toBe('c');
  page.layout(5);
  expect(page.gestures.visibleKey.value).toBe('c');
  page.unmount();
});

test('中途插入邻图导致视口对齐另一张图，原地松手保留该图', () => {
  const page = mountPager(pageKeys, 'b');
  page.start();
  page.move(-240);
  page.gestures.visibleKey.value = 'c';
  page.update(['a', 'b', 'x', 'c', 'd']);
  page.layout(5);
  expect(page.gestures.scrollX.value).toBe(1200);
  page.release(-240, -100);
  expect(page.gestures.snapTarget.value).toBeNull();
  expect(page.gestures.visibleKey.value).toBe('c');
  page.unmount();
});

test('可见两页保留时，替换后续邻图也保留上次翻页目标', () => {
  const page = mountPager(pageKeys, 'a');
  page.gestures.scrollX.value = 80;
  page.gestures.snapTarget.value = { offset: width, hash: 'b' };
  page.start();
  page.move(-30);
  page.update(['a', 'b', 'x', 'c', 'd']);
  page.layout(5);
  page.release(-30, 0);
  expect(page.gestures.snapTarget.value?.hash).toBe('b');
  page.unmount();
});

test('向外拖动期间末尾追加图片，手指回到原位时仍停在首图', () => {
  const page = mountPager(pageKeys, 'a');
  page.start();
  page.move(100);
  page.update([...pageKeys, 'x']);
  page.layout(5);
  page.move(0);
  expect(page.gestures.scrollX.value).toBe(0);
  page.unmount();
});

test('目标被移除时，回拖可翻页的位移也应实际移动画面', () => {
  const page = mountPager(pageKeys, 'a');
  page.gestures.scrollX.value = 20;
  page.gestures.snapTarget.value = { offset: width, hash: 'b' };
  page.start();
  page.move(200);
  page.update(['a', 'c', 'd']);
  page.layout(3);
  page.move(120);
  expect(page.gestures.scrollX.value).toBe(80);
  page.release(120, 0);
  expect(page.gestures.snapTarget.value?.hash).toBe('c');
  page.unmount();
});

test('新首图布局前，双指仍在屏幕上已对齐的图上接管', () => {
  const page = mountPager(pageKeys, 'b', 'file:///b.png');
  page.gestures.scrollX.value = 450;
  page.gestures.snapTarget.value = { offset: 2 * width, hash: 'c' };
  page.start();
  page.move(50);
  page.update(['x', ...pageKeys]);
  expect(page.pinchFail()).toEqual([]);
  page.secondFinger();
  expect(page.gestures.scrollX.value).toBe(width);
  page.unmount();
});

test('布局待更新时不允许删除位置已变动的选中图', () => {
  const page = mountPager(pageKeys, 'b');
  expect(page.isSettled()).toBe(true);
  page.update(['x', ...pageKeys]);
  expect(page.isSettled()).toBe(false);
  page.layout(5);
  expect(page.isSettled()).toBe(true);
  page.unmount();
});

test('拖至原邻图并对齐后插入图片，松手保留屏幕上的图', () => {
  const page = mountPager(['a', 'b', 'c'], 'c');
  page.gestures.scrollX.value = 750;
  page.gestures.snapTarget.value = { offset: width, hash: 'b' };
  page.start();
  page.move(-120);
  page.update(['a', 'b', 'x', 'c']);
  page.layout(4);
  page.release(-120, 0);
  expect(page.gestures.scrollX.value).toBe(3 * width);
  expect(page.gestures.snapTarget.value).toBeNull();
  page.unmount();
});
