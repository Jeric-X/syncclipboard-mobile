import { act, render, type RenderResult } from '@testing-library/react-native';
import { hostNode, hostNodes } from '../helpers/renderer';
import React from 'react';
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
import { useAnimatedStyle, withTiming } from 'react-native-reanimated';
import { HistoryImagePage } from '@/components/HistoryImagePage';
import { useHistoryImagePager, type ImagePageGestures } from '@/components/useHistoryImagePager';
import type { HistoryItem } from '@/types/clipboard';

const mockReadHeader = jest.fn(async () => new Uint8Array(8));
const mockCloseHeader = jest.fn();
jest.mock('expo-file-system', () => ({
  FileMode: { ReadOnly: 'r' },
  File: class {
    open() {
      return { readBytes: mockReadHeader, close: mockCloseHeader };
    }
  },
}));

// 保留手势库的注册和组合逻辑，通过替身读取实际传给检测器的手势。
jest.mock('react-native-gesture-handler', () => {
  const actual = jest.requireActual('react-native-gesture-handler');
  const { createElement } = jest.requireActual('react');
  return {
    ...actual,
    GestureDetector: (props: React.ComponentProps<typeof GestureDetector>) =>
      createElement(
        'GestureDetector',
        { gesture: props.gesture },
        createElement(actual.GestureDetector, props)
      ),
  };
});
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
  withTiming: jest.fn((target: number) => target),
  clamp: (value: number, low: number, high: number) => Math.max(low, Math.min(high, value)),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Icon' }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));

const pageKeys = ['a', 'b', 'c', 'd'];
const width = 400;

function renderPage(
  item: HistoryItem,
  pageIndex: number,
  gestures: ImagePageGestures,
  close: () => void,
  toggle: () => void
) {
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
      progress={{ value: 1 } as typeof shared}
      dismissY={shared}
      thumbnailTurns={shared}
      onClose={close}
      onError={jest.fn()}
      onToggleControls={toggle}
    />
  );
}

async function mountPager(keys: string[], touched: string, fileUri?: string) {
  let pager!: ReturnType<typeof useHistoryImagePager>;
  const scroll = jest.fn();
  const close = jest.fn();
  const toggle = jest.fn();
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
        {renderPage(images[pageIndex], pageIndex, gestures, close, toggle)}
      </GestureHandlerRootView>
    );
  }
  const view = await render(<Harness keys={keys} />);
  pager.onContentSizeChange(keys.length * width);
  const composition = () => hostNode(view, 'GestureDetector').props.gesture;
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
    close,
    toggle,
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
    pinchFail(touches = 2) {
      const fail = jest.spyOn(GestureStateManager, 'fail').mockImplementation(() => {});
      try {
        down(movement()[0], touches);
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
    async update(next: string[]) {
      await view.rerender(<Harness keys={next} />);
    },
    layout(count: number) {
      pager.onContentSizeChange(count * width);
    },
    unmount: view.unmount,
  };
}

async function dragDuringSnap(
  touched: number,
  selected: number | null,
  offset: number,
  dx: number,
  velocity: number,
  success = true
) {
  const page = await mountPager(pageKeys, pageKeys[touched]);
  page.gestures.scrollX.value = offset;
  page.gestures.snapTarget.value =
    selected === null ? null : { offset: selected * width, hash: pageKeys[selected] };
  page.start();
  page.move(dx);
  page.release(dx, velocity, success);
  await page.unmount();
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
  async (touched, selected, offset, dx, velocity, expected) => {
    const commands = await dragDuringSnap(touched, selected, offset, dx, velocity);
    expect(commands[0][0]).toBe(offset - dx);
    expect(commands.at(-1)).toEqual([expected * width, offset - dx, pageKeys[expected]]);
  }
);

test('双击优先于单击，捏合和拖动同时识别并阻止原生翻页', async () => {
  const page = await mountPager(pageKeys, 'b');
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
  await page.unmount();
});

async function mountZoomPage(x: number, y: number) {
  const density = PixelRatio.get();
  const probe = jest.spyOn(Image, 'getSize').mockImplementation(async () => ({
    width: 300 * density,
    height: 400 * density,
  }));
  const page = await mountPager(['a', 'b'], 'a', 'file:///a.png');
  const [tap] = page.composition().gestures[0].gestures as TapGesture[];
  const doubleTap = createGestureController(tap);
  const transform = () => jest.mocked(useAnimatedStyle).mock.lastCall![0]().transform;
  return {
    ...page,
    transform,
    zoom(target: number, scale: number) {
      jest.mocked(withTiming).mockReturnValueOnce(scale);
      doubleTap.begin();
      doubleTap.activate();
      doubleTap.end({ x, y });
      expect(jest.mocked(withTiming).mock.lastCall![0]).toBe(target);
      return transform();
    },
    async unmount() {
      probe.mockRestore();
      await page.unmount();
    },
  };
}

// 400 × 800 的面板中，三倍放大后最多向右平移 250、向下平移 200。
test.each([
  [60, 210, 250, 200],
  [340, 590, -250, -200],
  [180, 440, 40, -80],
])('双击 (%i, %i) 时，缩放和平移始终使用相同进度', async (x, y, dx, dy) => {
  const page = await mountZoomPage(x, y);
  const { zoom } = page;
  try {
    expect(zoom(3, 2)).toEqual([
      { translateX: dx / 2 },
      { translateY: dy / 2 },
      { rotate: '0deg' },
      { scale: 2 },
    ]);
    // 中途再次双击，沿原路径缩回。
    expect(zoom(1, 1.5)).toEqual([
      { translateX: dx / 4 },
      { translateY: dy / 4 },
      { rotate: '0deg' },
      { scale: 1.5 },
    ]);
  } finally {
    await page.unmount();
  }
});

test.each([false, true])('双击动画期间开始的拖动和捏合整次忽略（还原 %s）', async (restore) => {
  const page = await mountZoomPage(340, 590);
  try {
    page.zoom(3, 3);
    if (restore) {
      page.zoom(1, 1);
    }
    // 倍率已经到达终点，动画完成回调还未执行。
    const finish = jest.mocked(withTiming).mock.lastCall![2]!;
    const before = page.transform();
    expect(page.pinchFail(1)).toEqual([page.movement()[0].handlerTag]);
    page.start();
    page.move(-100);
    expect(page.scroll).not.toHaveBeenCalled();
    finish(true);
    page.move(120, 150);
    page.release(120, 0, true, 150);
    expect(page.transform()).toEqual(before);
    expect(page.close).not.toHaveBeenCalled();
    expect(page.scroll).not.toHaveBeenCalled();

    // 抬手后新的触摸正常响应。
    expect(page.pinchFail()).toEqual([]);
    page.start();
    page.move(0, 20);
    expect(page.transform()).not.toEqual(before);
  } finally {
    await page.unmount();
  }
});

test('捏合后抬起一指，焦点移到剩余手指时保留最后的双指画面', async () => {
  const page = await mountZoomPage(200, 400);
  try {
    const pinch = createGestureController(page.movement()[0]);
    const center = { focalX: 200, focalY: 400, numberOfPointers: 2 };
    pinch.begin();
    pinch.activate(center);
    pinch.update({ ...center, scale: 3 });
    const before = page.transform();
    expect(before).toContainEqual({ scale: 3 });
    const remaining = { numberOfPointers: 1, focalX: 260, focalY: 550 };
    pinch.update({ ...remaining, scale: 3 });
    expect(page.transform()).toEqual(before);
    pinch.update({ ...remaining, focalY: 560, scale: 2.8 });
    pinch.end();
    expect(page.transform()).toEqual(before);
  } finally {
    await page.unmount();
  }
});

test('没有落指事件的捏合也不能中断双击动画', async () => {
  const page = await mountZoomPage(340, 590);
  try {
    const before = page.zoom(3, 3);
    const finish = jest.mocked(withTiming).mock.lastCall![2]!;
    const pinch = createGestureController(page.movement()[0]);
    const center = { focalX: 200, focalY: 400 };
    pinch.begin();
    pinch.activate(center);
    pinch.update({ ...center, scale: 0.5 });
    expect(page.transform()).toEqual(before);
    finish(true);
    pinch.update({ ...center, scale: 0.5 });
    expect(page.transform()).toEqual(before);
  } finally {
    await page.unmount();
  }
});

test('翻页途中未对齐的图片拒绝捏合，取消后释放翻页手势', async () => {
  const page = await mountPager(pageKeys, 'b', 'file:///b.png');
  page.start();
  page.move(-125);
  expect(page.pinchFail()).toEqual([page.movement()[0].handlerTag]);
  page.release(-125, -900, false);
  expect(page.gestures.pagingOwner.value).toBeNull();
  expect(page.gestures.snapTarget.value?.hash).toBe('b');
  await page.unmount();
});

test('未激活的拖动失败和纵拖被取消均不退出，下一次松手仍可退出', async () => {
  const page = await mountPager(pageKeys, 'b');
  page.failBeforeActivation();
  page.start();
  page.move(0, 100);
  page.release(0, 0, false, 100);
  expect(page.close).not.toHaveBeenCalled();
  expect(page.scroll).not.toHaveBeenCalled();
  page.start();
  page.release(0, 0, true, 100);
  expect(page.close).toHaveBeenCalledTimes(1);
  await page.unmount();
});

test('接管翻页后被取消，回到上次选定的图片', async () => {
  const commands = await dragDuringSnap(0, 1, 80, -130, -1000, false);
  expect(commands.at(-1)?.[2]).toBe('b');
});

test('列表移除相邻页后，松手从已对齐的实际位置结算', async () => {
  const page = await mountPager(pageKeys, 'b');
  page.start();
  page.move(-40);
  await page.update(['a', 'b', 'd']);
  page.layout(3);
  expect(page.gestures.scrollX.value).toBe(400);
  page.release(-40, -60);
  expect(page.scroll.mock.calls).toEqual([[440, 400, null]]);
  await page.unmount();
});

test('在已停稳的第一页继续向外拖动时不发送原生拖动指令', async () => {
  const commands = await dragDuringSnap(0, null, 0, 140, 900);
  expect(commands).toHaveLength(0);
});

test('首图被删除且新布局尚未完成，按已显示的图片继续翻页', async () => {
  const page = await mountPager(['x', ...pageKeys], 'b');
  await page.update(pageKeys);
  page.start();
  page.move(-120);
  page.layout(4);
  page.move(-130);
  page.release(-130, -900);
  expect(page.scroll.mock.calls.slice(-2)).toEqual([
    [530, 520, null],
    [800, 530, 'c'],
  ]);
  await page.unmount();
});

test('第一页向外拖动时插入新首图，后续只移动手指新增的距离', async () => {
  const page = await mountPager(pageKeys, 'a');
  page.start();
  page.move(100);
  await page.update(['x', ...pageKeys]);
  page.layout(5);
  page.move(101);
  expect(page.scroll).toHaveBeenLastCalledWith(399, 400, null);
  await page.unmount();
});

test('纵拖退出大图预览，第二指接管时取消返回且不翻页', async () => {
  const page = await mountPager(pageKeys, 'b');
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
  await page.unmount();
});

test('中断翻页并拖回原图后，第二指可以就地接管', async () => {
  const page = await mountPager(pageKeys, 'a');
  page.gestures.scrollX.value = 250;
  page.gestures.visibleKey.value = 'b';
  page.gestures.snapTarget.value = { offset: width, hash: 'b' };
  page.start();
  page.move(250);
  page.secondFinger();
  page.release(250, 0);
  expect(page.gestures.scrollX.value).toBe(0);
  expect(page.gestures.snapTarget.value).toBeNull();
  await page.unmount();
});

test.each([
  [-75, -100, 'c'],
  [-74, -100, 'b'],
  [75, 100, 'a'],
  [-10, -451, 'c'],
  [-9, -900, 'b'],
  [-10, -450, 'b'],
  [-10, 900, 'b'],
])('屏宽 400、位移 %i、松手速度 %i 时选中 %s', async (dx, velocity, expected) => {
  const commands = await dragDuringSnap(1, null, width, dx, velocity);
  expect(commands.at(-1)?.[2]).toBe(expected);
});

test.each([
  [1206, 8248, 1206, 8248],
  [30000, 900, 10240, 307.2],
  [8192, 6144, 4096, 3072],
])('预览 %i × %i 时保留预算内的细节且首帧仍完整贴屏', async (w, h, targetW, targetH) => {
  const probe = jest
    .spyOn(Image, 'getSize')
    .mockImplementation(async () => ({ width: w, height: h }));
  const page = await mountPager(['a'], 'a', 'file:///a.jpg');
  try {
    const frame = hostNodes(page.view, 'AnimatedView').at(-1)!;
    const layout = StyleSheet.flatten(frame.props.style);
    expect(layout.width * PixelRatio.get()).toBeCloseTo(targetW);
    expect(layout.height * PixelRatio.get()).toBeCloseTo(targetH);
    const transform = jest.mocked(useAnimatedStyle).mock.lastCall![0]().transform;
    const fit = Math.min(400 / layout.width, 800 / layout.height);
    expect(transform).toContainEqual({ scale: expect.closeTo(fit, 6) });
    if (w === targetW) {
      expect(hostNode(page.view, 'Image').props.resizeMethod).toBe('none');
    }
  } finally {
    probe.mockRestore();
    await page.unmount();
  }
});

test.each([
  ['ios', 4000, 6000, 4344],
  ['ios', 6000, 4000, 4344],
  ['android', 4096, 3073, 4095],
] as const)('%s 超限图片按长边等比解码（%i × %i）', async (os, w, h, edge) => {
  const oldPlatform = Platform.OS;
  Platform.OS = os;
  const probe = jest
    .spyOn(Image, 'getSize')
    .mockImplementation(async () => ({ width: w, height: h }));
  try {
    if (os === 'android') {
      mockReadHeader.mockResolvedValueOnce(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0));
    }
    const page = await mountPager(['a'], 'a', 'file:///a.jpg');
    const image = hostNode(page.view, 'ExpoImage');
    expect(image.props.enforceEarlyResizing).toBe(true);
    expect(image.props.source).toMatchObject({ width: edge, height: edge });
    expect(image.props.contentFit).toBe('contain');
    await page.unmount();
  } finally {
    probe.mockRestore();
    Platform.OS = oldPlatform;
  }
});

test.each([
  ['49444154', 'ExpoImage'],
  ['6163544c', 'Image'],
  ['69545874', 'Image'],
])('Android 超限 PNG 仅在确定为静态图后按长边解码（%s）', async (chunk, loader) => {
  const oldPlatform = Platform.OS;
  Platform.OS = 'android';
  const probe = jest
    .spyOn(Image, 'getSize')
    .mockImplementation(async () => ({ width: 4096, height: 3073 }));
  const header = '89504e470d0a1a0a0000000d49484452' + '00'.repeat(17) + '00000008' + chunk;
  mockReadHeader.mockResolvedValueOnce(Uint8Array.from(Buffer.from(header, 'hex')));
  mockCloseHeader.mockClear();
  try {
    const page = await mountPager(['a'], 'a', 'file:///a.png');
    const image = hostNode(page.view, loader);
    if (loader === 'ExpoImage') {
      expect(image.props.source.width).toBe(4095);
    } else {
      expect(image.props.resizeMethod).toBe('resize');
    }
    expect(mockCloseHeader).toHaveBeenCalledTimes(1);
    await page.unmount();
  } finally {
    probe.mockRestore();
    Platform.OS = oldPlatform;
  }
});

test.each([
  ['android', 180, 90, 180],
  ['ios', 180, 90, 180],
  ['android', 30000, 900, 10240],
  ['ios', 8192, 6144, 4096],
] as const)(
  '%s 仅从加载回调测量时，首个可见帧保持比例且遵守尺寸上限（%i × %i）',
  async (os, w, h, targetWidth) => {
    const oldPlatform = Platform.OS;
    Platform.OS = os;
    const probe = jest
      .spyOn(Image, 'getSize')
      .mockImplementation(() => Promise.reject(new Error('no metadata')));
    let view!: RenderResult;
    try {
      view = (await mountPager(['small'], 'small', 'file:///small.png')).view;
      await act(async () => {
        await Promise.resolve();
      });
      const image = () => hostNode(view, 'Image');
      expect(StyleSheet.flatten(image().props.style).opacity).toBe(0);
      const size = { width: w, height: h };
      await act(() => image().props.onLoad({ nativeEvent: { source: size } }));
      const frame = hostNodes(view, 'AnimatedView').at(-1)!;
      const layout = StyleSheet.flatten(frame.props.style);
      expect(layout.width * PixelRatio.get()).toBeCloseTo(targetWidth);
      expect(layout.height * PixelRatio.get()).toBeCloseTo((targetWidth * h) / w);
      expect(StyleSheet.flatten(image().props.style).opacity ?? 1).toBe(1);
      // 回调可能给出已降采样的尺寸，不能据此解除原图解码限制。
      expect(image().props.resizeMethod).toBe('resize');
    } finally {
      if (view) {
        await view.unmount();
      }
      probe.mockRestore();
      Platform.OS = oldPlatform;
    }
  }
);

test('边界外的拖动不能翻到中途插入的新首图', async () => {
  const page = await mountPager(pageKeys, 'a');
  page.start();
  page.move(100);
  await page.update(['x', ...pageKeys]);
  page.layout(5);
  page.release(100, 900);
  expect(page.gestures.snapTarget.value).toBeNull();
  expect(page.gestures.scrollX.value).toBe(width);
  await page.unmount();
});

test('连续翻页目标在拖动中被删除，从保留的图计算后续滑动', async () => {
  const page = await mountPager(pageKeys, 'a');
  page.gestures.scrollX.value = 80;
  page.gestures.snapTarget.value = { offset: width, hash: 'b' };
  page.start();
  page.move(-20);
  await page.update(['a', 'c', 'd']);
  page.layout(3);
  page.move(-120);
  page.release(-120, -100);
  expect(page.gestures.snapTarget.value).toEqual({ offset: width, hash: 'c' });
  await page.unmount();
});

test('手指在新布局提交之前松开时，仍按显示顺序选图', async () => {
  const page = await mountPager(pageKeys, 'b');
  page.start();
  page.move(-120);
  await page.update(['a', 'b', 'x', 'c', 'd']);
  page.release(-120, -100);
  expect(page.gestures.snapTarget.value?.hash).toBe('c');
  page.layout(5);
  expect(page.gestures.visibleKey.value).toBe('c');
  await page.unmount();
});

test('中途插入邻图导致视口对齐另一张图，原地松手保留该图', async () => {
  const page = await mountPager(pageKeys, 'b');
  page.start();
  page.move(-240);
  page.gestures.visibleKey.value = 'c';
  await page.update(['a', 'b', 'x', 'c', 'd']);
  page.layout(5);
  expect(page.gestures.scrollX.value).toBe(1200);
  page.release(-240, -100);
  expect(page.gestures.snapTarget.value).toBeNull();
  expect(page.gestures.visibleKey.value).toBe('c');
  await page.unmount();
});

test('可见两页保留时，替换后续邻图也保留上次翻页目标', async () => {
  const page = await mountPager(pageKeys, 'a');
  page.gestures.scrollX.value = 80;
  page.gestures.snapTarget.value = { offset: width, hash: 'b' };
  page.start();
  page.move(-30);
  await page.update(['a', 'b', 'x', 'c', 'd']);
  page.layout(5);
  page.release(-30, 0);
  expect(page.gestures.snapTarget.value?.hash).toBe('b');
  await page.unmount();
});

test('向外拖动期间末尾追加图片，手指回到原位时仍停在首图', async () => {
  const page = await mountPager(pageKeys, 'a');
  page.start();
  page.move(100);
  await page.update([...pageKeys, 'x']);
  page.layout(5);
  page.move(0);
  expect(page.gestures.scrollX.value).toBe(0);
  await page.unmount();
});

test('目标被移除时，回拖可翻页的位移也应实际移动画面', async () => {
  const page = await mountPager(pageKeys, 'a');
  page.gestures.scrollX.value = 20;
  page.gestures.snapTarget.value = { offset: width, hash: 'b' };
  page.start();
  page.move(200);
  await page.update(['a', 'c', 'd']);
  page.layout(3);
  page.move(120);
  expect(page.gestures.scrollX.value).toBe(80);
  page.release(120, 0);
  expect(page.gestures.snapTarget.value?.hash).toBe('c');
  await page.unmount();
});

test('新首图布局前，双指仍在屏幕上已对齐的图上接管', async () => {
  const page = await mountPager(pageKeys, 'b', 'file:///b.png');
  page.gestures.scrollX.value = 450;
  page.gestures.snapTarget.value = { offset: 2 * width, hash: 'c' };
  page.start();
  page.move(50);
  await page.update(['x', ...pageKeys]);
  expect(page.pinchFail()).toEqual([]);
  page.secondFinger();
  expect(page.gestures.scrollX.value).toBe(width);
  await page.unmount();
});

test('布局待更新时不允许删除位置已变动的选中图', async () => {
  const page = await mountPager(pageKeys, 'b');
  expect(page.isSettled()).toBe(true);
  await page.update(['x', ...pageKeys]);
  expect(page.isSettled()).toBe(false);
  page.layout(5);
  expect(page.isSettled()).toBe(true);
  await page.unmount();
});

test('拖至原邻图并对齐后插入图片，松手保留屏幕上的图', async () => {
  const page = await mountPager(['a', 'b', 'c'], 'c');
  page.gestures.scrollX.value = 750;
  page.gestures.snapTarget.value = { offset: width, hash: 'b' };
  page.start();
  page.move(-120);
  await page.update(['a', 'b', 'x', 'c']);
  page.layout(4);
  page.release(-120, 0);
  expect(page.gestures.scrollX.value).toBe(3 * width);
  expect(page.gestures.snapTarget.value).toBeNull();
  await page.unmount();
});
