import React from 'react';
import { Platform, RefreshControl, type ScrollViewProps } from 'react-native';
import { useSharedValue, withTiming, type EasingFunction } from 'react-native-reanimated';
import { HistoryCategoryPager } from '@/components/HistoryCategoryPager';
// @ts-expect-error react-test-renderer 未提供类型声明
import TestRenderer, { act } from 'react-test-renderer';
import 'react-native-gesture-handler/jestSetup';
import { HistoryImageGrid } from '@/components/HistoryImageGrid';
import type { HistoryItem } from '@/types/clipboard';
import {
  Gesture,
  NativeViewGestureHandler,
  type GestureStateManager,
  type GestureTouchEvent,
  type TouchData,
} from 'react-native-gesture-handler';
import { HistoryCategoryGesture } from '@/components/HistoryCategoryGesture';
import { categorySwipeDirection, HistoryPageContext } from '@/components/historyCategorySwipe';

jest.mock('react-native-gesture-handler', () => ({
  ...jest.requireActual('react-native-gesture-handler'),
  GestureDetector: 'CategoryDetector',
  ScrollView: mockGridScroll,
}));
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: { View: 'AnimatedView', createAnimatedComponent: mockCreateAnimatedComponent },
  useSharedValue: jest.fn((value: unknown) => ({ value })),
  Easing: { out: jest.fn(), cubic: jest.fn() },
  useAnimatedRef: () => jest.fn(),
  useAnimatedReaction: jest.fn(),
  useAnimatedScrollHandler: jest.fn(),
  useAnimatedStyle: (style: () => unknown) => style(),
  useDerivedValue: mockUseDerivedValue,
  useAnimatedProps: mockUseAnimatedProps,
  cancelAnimation: jest.fn(),
  withClamp: (_config: unknown, value: number) => value,
  withTiming: jest.fn((value: number, _config: unknown, finish?: (done: boolean) => void) => {
    finish?.(true);
    return value;
  }),
}));
jest.mock('react-native-worklets', () => ({
  scheduleOnRN: (fn: () => void, ...args: []) => fn(...args),
}));
jest.mock('@/components/HistoryImageTile', () => ({
  HISTORY_TILE_PADDING: 2,
  HistoryThumbnailFrame: jest.requireActual('react').createContext(null),
}));
jest.mock('@/hooks/useHistoryDisplaySettings', () => ({
  MIN_GRID_COLUMNS: 1,
  MAX_GRID_COLUMNS: 6,
}));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));

function mockGridScroll(props: ScrollViewProps) {
  return React.createElement('GridScroll', props, props.refreshControl, props.children);
}

// Reanimated 会把动画属性的初始值转发给其包裹的组件。
function mockCreateAnimatedComponent(Component: React.ElementType) {
  return function MockAnimated({
    animatedProps,
    ...props
  }: {
    animatedProps?: { initial: Record<string, unknown> };
    [key: string]: unknown;
  }) {
    return React.createElement(Component, { ...props, ...animatedProps?.initial });
  };
}

// 保留初始值，并允许断言 UI 线程当前会写入的值。
function mockUseAnimatedProps(read: () => unknown) {
  return { initial: React.useState(read)[0], current: read };
}

// 原生共享值在重新渲染时保留身份，读取时使用最新的计算函数。
function mockUseDerivedValue(read: () => unknown) {
  const latest = React.useRef(read);
  latest.current = read;
  return React.useMemo(
    () => ({
      get value() {
        return latest.current();
      },
    }),
    []
  );
}

test('点选分类会同步提交，即使 UI 线程尚未执行这次选中值的写入', () => {
  const change = jest.fn();
  // Android 上从 JS 写共享值会排队，立即读取时仍可能读到旧分类。
  const delayed = {
    get value() {
      return 1;
    },
    set value(_next: number) {},
  };
  jest.mocked(useSharedValue).mockReturnValueOnce(delayed as ReturnType<typeof useSharedValue>);
  let view: ReturnType<typeof TestRenderer.create>;
  act(() => {
    view = TestRenderer.create(
      <HistoryCategoryPager
        routes={[{ key: 'Image' }, { key: 'File' }]}
        index={1}
        onIndexChange={change}
        renderScene={() => null}
      />
    );
  });
  act(() => view.root.findAllByProps({ accessibilityRole: 'tab' })[0].props.onPress());
  expect(change.mock.calls).toEqual([[0]]);
  act(() => view.unmount());
});

test('快速大范围纵滑即使有明显横向位移也不切换分类', () => {
  expect(categorySwipeDirection(100, -360, 390)).toBe(0);
  expect(categorySwipeDirection(-85, 70, 390)).toBe(0);
});

test('只提交足够长且方向明确的横滑', () => {
  expect(categorySwipeDirection(-80, 15, 390)).toBe(1);
  expect(categorySwipeDirection(100, -25, 390)).toBe(-1);
  expect(categorySwipeDirection(20, 2, 390)).toBe(0);
});

test.each([
  [240, 24],
  [390, 31.2],
  [768, 40],
])('宽 %i 时横拖门槛为 %f', (width, distance) => {
  expect(categorySwipeDirection(distance - 0.1, 0, width)).toBe(0);
  expect(categorySwipeDirection(-distance - 0.1, distance / 2, width)).toBe(1);
});

function mountCategoryGesture(grid?: React.ReactElement) {
  const select = jest.fn();
  const pager = {
    index: 1,
    width: 390,
    lastIndex: 4,
    axis: 1,
    selected: { value: 1 },
    position: { value: 1 },
    select,
    prepare: jest.fn(),
  };
  let view: ReturnType<typeof TestRenderer.create>;
  act(() => {
    view = TestRenderer.create(
      <HistoryPageContext.Provider
        value={pager as unknown as React.ContextType<typeof HistoryPageContext>}
      >
        {grid ?? <HistoryCategoryGesture>{() => <></>}</HistoryCategoryGesture>}
      </HistoryPageContext.Provider>
    );
  });
  const detector = view.root.findByType('CategoryDetector').props.gesture;
  const gesture: ReturnType<typeof Gesture.Manual> = grid ? detector.toGestureArray()[0] : detector;
  const manager = {
    fail: jest.fn(),
    activate: jest.fn(),
    end: jest.fn(),
  } as unknown as GestureStateManager;
  const point = (id: number, x: number, y = 10): TouchData => ({
    id,
    x,
    y,
    absoluteX: x,
    absoluteY: y,
  });
  const touch = (
    callback: 'onTouchesDown' | 'onTouchesMove' | 'onTouchesUp',
    all: TouchData[],
    changed = all
  ) => {
    const event = {
      allTouches: all,
      changedTouches: changed,
      numberOfTouches: all.length,
    } as GestureTouchEvent;
    gesture.handlers[callback]?.(event, manager);
  };
  return { pager, view, point, touch, select, gesture, manager };
}

test('达到阈值后跟手，可回拖取消；松手只收尾一次，多指期间重新计距', () => {
  const { pager, view, point, touch, select, gesture } = mountCategoryGesture();
  touch('onTouchesDown', [point(0, 0)]);
  touch('onTouchesMove', [point(0, 4, 45)]);
  touch('onTouchesUp', [point(0, 130, 48)]);
  expect(select).not.toHaveBeenCalled();

  // 起手轻微斜向偏移后，仍然能以清楚的横滑结束。
  touch('onTouchesDown', [point(0, 0)]);
  touch('onTouchesMove', [point(0, 11, 25)]);
  touch('onTouchesUp', [point(0, -70, 36)]);
  expect(select.mock.calls).toEqual([[2]]);
  select.mockClear();
  pager.selected.value = pager.position.value = 1;

  touch('onTouchesDown', [point(0, 0)]);
  touch('onTouchesMove', [point(0, -20)]);
  expect(pager.position.value).toBe(1);
  touch('onTouchesMove', [point(0, -90)]);
  expect(pager.position.value).toBeCloseTo(1 + 90 / 390);
  touch('onTouchesMove', [point(0, -45)]);
  expect(pager.position.value).toBeCloseTo(1 + 45 / 390);
  jest.mocked(withTiming).mockClear();
  touch('onTouchesUp', [point(0, -9)]);
  expect(pager.position.value).toBe(1);
  expect(withTiming).toHaveBeenCalledTimes(1);
  expect(select).not.toHaveBeenCalled();

  for (const distance of [5, 90]) {
    touch('onTouchesDown', [point(0, 0)]);
    touch('onTouchesMove', [point(0, 25)]);
    touch('onTouchesDown', [point(0, 25), point(1, 150)], [point(1, 150)]);
    expect(pager.position.value).toBe(1);
    touch('onTouchesMove', [point(0, 120), point(1, 210)]);
    touch('onTouchesUp', [point(0, 120), point(1, 210)], [point(0, 120)]);
    touch('onTouchesUp', [point(1, 210 + distance)]);
  }
  // 分类更新及手势结束都不能把位置写回旧分类，也不能再次启动收尾动画。
  expect(select.mock.calls).toEqual([[0]]);
  expect(pager.position.value).toBe(0);
  expect(withTiming).toHaveBeenCalledTimes(2);
  gesture.handlers.onFinalize?.(
    {} as Parameters<NonNullable<typeof gesture.handlers.onFinalize>>[0],
    false
  );
  expect(pager.position.value).toBe(0);
  expect(withTiming).toHaveBeenCalledTimes(2);
  act(() => view.unmount());
});

test('横滑锁定后纵向移动不影响松手切页，回到原点附近仍可取消', () => {
  const { view, touch, point, pager, select } = mountCategoryGesture();
  touch('onTouchesDown', [point(0, 140, 100)]);
  touch('onTouchesMove', [point(0, 60, 102)]);
  touch('onTouchesMove', [point(0, 60, 380)]);
  expect(pager.position.value).toBeCloseTo(1 + 80 / 390);
  touch('onTouchesUp', [point(0, 60, 380)]);
  expect(select).toHaveBeenCalledWith(2);
  act(() => view.unmount());
});

test('横滑收尾沿用最近的有符号速度，停住再放手时从静止开始', () => {
  const { view, touch, point, pager } = mountCategoryGesture();
  let now = 0;
  const clock = jest.spyOn(performance, 'now').mockImplementation(() => now);
  function initialPageVelocity(from: number) {
    const [target, config] = jest.mocked(withTiming).mock.lastCall!;
    const t = 0.000001;
    return (
      ((Number(target) - from) * (config!.easing as EasingFunction)(t) * 1000) /
      (config!.duration! * t)
    );
  }
  try {
    const release = (step: number, pause = 0) => {
      pager.selected.value = pager.position.value = 1;
      touch('onTouchesDown', [point(0, 200)]);
      now += 160;
      touch('onTouchesMove', [point(0, 100)]);
      for (let i = 1; i <= 5; i++) {
        now += 10;
        touch('onTouchesMove', [point(0, 100 + step * i)]);
      }
      now += pause;
      touch('onTouchesUp', [point(0, 100 + step * 5)]);
      return initialPageVelocity(1 + (100 - step * 5) / 390);
    };
    expect(release(-2)).toBeCloseTo(200 / 390, 1);
    expect(release(-12)).toBeCloseTo(1200 / 390, 1);
    expect(release(5)).toBeCloseTo(-500 / 390, 1);
    expect(release(-12, 150)).toBeCloseTo(0, 3);

    // 低帧率下松手可能恰好落在两次移动之间，窗口左端仍需插值。
    pager.selected.value = pager.position.value = 1;
    touch('onTouchesDown', [point(0, 200)]);
    now += 160;
    touch('onTouchesMove', [point(0, 100)]);
    now += 40;
    touch('onTouchesMove', [point(0, 70)]);
    now += 25;
    touch('onTouchesUp', [point(0, 70)]);
    const expected = (750 * 23) / 48 / 390;
    expect(initialPageVelocity(1 + 130 / 390)).toBeCloseTo(expected);
  } finally {
    clock.mockRestore();
    act(() => view.unmount());
  }
});

test.each([0, 1])('已锁定横拖时第二指不能接管，抬起触点 %i 后连续跟手', (lifted) => {
  const { point, touch, pager, select, view } = mountCategoryGesture();
  const first = point(0, 200),
    second = point(1, 290);
  touch('onTouchesDown', [point(0, 280)]);
  touch('onTouchesMove', [first]);
  const held = pager.position.value;
  touch('onTouchesDown', [first, second], [second]);
  touch('onTouchesMove', [point(0, 120), point(1, 320)]);
  expect(pager.position.value).toBe(held);
  const pair = [point(0, 120), point(1, 320)];
  touch('onTouchesUp', pair, [pair[lifted]]);
  const left = pair[1 - lifted];
  touch('onTouchesMove', [point(left.id, left.x - 20)]);
  expect(pager.position.value).toBeCloseTo(1 + 100 / 390);
  touch('onTouchesUp', [point(left.id, left.x - 20)]);
  expect(select).toHaveBeenCalledWith(2);
  act(() => view.unmount());
});

test('锁定横拖后双指一起抬起，按最后可见的位置完成切页', () => {
  const { point, touch, pager, select, view } = mountCategoryGesture();
  const pair = [point(0, 120), point(1, 260)];
  touch('onTouchesDown', [point(0, 200)]);
  touch('onTouchesMove', [pair[0]]);
  touch('onTouchesDown', pair, [pair[1]]);
  const spread = [point(0, 40), point(1, 340)];
  touch('onTouchesMove', spread);
  expect(pager.position.value).toBeCloseTo(1 + 80 / 390);
  touch('onTouchesUp', spread);
  expect(select.mock.calls).toEqual([[2]]);
  act(() => view.unmount());
});

test('松手动画正常结束后才提交分类，被打断的动画不提交', () => {
  const { point, touch, select, view } = mountCategoryGesture();
  jest.mocked(withTiming).mockImplementationOnce((value) => value);
  touch('onTouchesDown', [point(0, 200)]);
  touch('onTouchesMove', [point(0, 100)]);
  touch('onTouchesUp', [point(0, 100)]);
  expect(select).not.toHaveBeenCalled();
  const finish = jest.mocked(withTiming).mock.lastCall![2]!;
  finish(false);
  expect(select).not.toHaveBeenCalled();
  finish(true);
  expect(select).toHaveBeenCalledWith(2);
  act(() => view.unmount());
});

test.each([
  [-115, 3],
  [115, 1],
  [-10, 2],
])('上一页尚在收尾就再次横划 %i，从屏幕当前位置接手并停到分类 %i', (dx, target) => {
  const { point, touch, pager, view } = mountCategoryGesture();
  pager.selected.value = 2;
  pager.position.value = 1.49;
  touch('onTouchesDown', [point(0, 195)]);
  expect(pager.position.value).toBe(1.49);
  touch('onTouchesMove', [point(0, 195 + dx)]);
  expect(pager.position.value).toBeCloseTo(1.49 - dx / 390);
  touch('onTouchesUp', [point(0, 195 + dx)]);
  expect(pager.position.value).toBe(target);
  expect(pager.selected.value).toBe(target);
  expect(pager.select).toHaveBeenCalledWith(target);
  act(() => view.unmount());
});

test('接住动画后大幅度斜向纵滑，仍停到原定的分类', () => {
  const { point, touch, pager, view } = mountCategoryGesture();
  pager.selected.value = 2;
  pager.position.value = 1.49;
  touch('onTouchesDown', [point(0, 195)]);
  touch('onTouchesMove', [point(0, 110, 200)]);
  touch('onTouchesUp', [point(0, 90, 340)]);
  expect(pager.selected.value).toBe(2);
  expect(pager.position.value).toBe(2);
  act(() => view.unmount());
});

test('目标页在动画尾段收到纵滑，原生列表从按下就可滚动，移动中提交分类', () => {
  const { point, touch, pager, manager, view, select } = mountCategoryGesture();
  pager.selected.value = pager.index;
  pager.position.value = pager.index - 0.015;
  touch('onTouchesDown', [point(0, 100)]);
  expect(manager.activate).not.toHaveBeenCalled();
  touch('onTouchesMove', [point(0, 103, 85)]);
  expect(pager.position.value).toBe(pager.index);
  expect(select).toHaveBeenCalledWith(pager.index);
  touch('onTouchesUp', [point(0, 150, 155)]);
  expect(pager.selected.value).toBe(pager.index);
  act(() => view.unmount());
});

test('目标页收到尾帧的轻触后，仍提交目标分类，下一次横划可继续', () => {
  const { point, touch, pager, manager, select, view } = mountCategoryGesture();
  pager.position.value = pager.index - 0.002;
  touch('onTouchesDown', [point(0, 150)]);
  touch('onTouchesUp', [point(0, 150)]);
  expect(manager.activate).not.toHaveBeenCalled();
  expect(select.mock.calls).toEqual([[1]]);
  touch('onTouchesDown', [point(0, 150)]);
  touch('onTouchesMove', [point(0, 115)]);
  touch('onTouchesUp', [point(0, 115)]);
  expect(select.mock.calls).toEqual([[1], [2]]);
  act(() => view.unmount());
});

test('普通列表从静止开始横拖，锁定时主动接管且只接管一次', () => {
  const { point, touch, pager, manager, view } = mountCategoryGesture();
  touch('onTouchesDown', [point(0, 200)]);
  touch('onTouchesMove', [point(0, 190)]);
  expect(manager.activate).not.toHaveBeenCalled();
  touch('onTouchesMove', [point(0, 160)]);
  touch('onTouchesMove', [point(0, 110)]);
  expect(manager.activate).toHaveBeenCalledTimes(1);
  touch('onTouchesUp', [point(0, 110)]);
  expect(pager.selected.value).toBe(2);
  act(() => view.unmount());
});

test('普通行直到抬手才超过横划门槛时，先接管点击再结束切页', () => {
  const { point, touch, select, manager, view } = mountCategoryGesture();
  touch('onTouchesDown', [point(0, 200)]);
  touch('onTouchesMove', [point(0, 171)]);
  expect(manager.activate).not.toHaveBeenCalled();
  touch('onTouchesUp', [point(0, 166)]);
  expect(select).toHaveBeenCalledWith(2);
  expect(manager.activate).toHaveBeenCalledTimes(1);
  expect(manager.end).toHaveBeenCalledTimes(1);
  expect(manager.fail).not.toHaveBeenCalled();
  act(() => view.unmount());
});

test.each([
  [101, 0, undefined],
  [105, 1, undefined],
  [190, 1, 2],
])('双指初始间距 100，最终间距 %i 时按需启动帧循环和保存列数', (span, frames, saved) => {
  const save = jest.fn();
  const frame = jest.spyOn(global, 'requestAnimationFrame').mockReturnValue(1);
  const { point, touch, manager, view } = mountCategoryGesture(
    <HistoryImageGrid
      initialColumns={3}
      onColumnsChange={save}
      data={[{ profileHash: 'a' } as HistoryItem]}
      onPressItem={jest.fn()}
      onLongPressItem={jest.fn()}
      renderItem={() => null}
      ListEmptyComponent={() => null}
      refreshing={false}
    />
  );
  try {
    const a = point(0, 20),
      b = point(1, 120);
    touch('onTouchesDown', [a]);
    act(() => touch('onTouchesDown', [a, b], [b]));
    expect(manager.activate).toHaveBeenCalled();
    expect(frame).not.toHaveBeenCalled();
    const moved = point(1, 20 + span);
    act(() => touch('onTouchesMove', [a, moved]));
    expect(frame).toHaveBeenCalledTimes(frames);
    touch('onTouchesUp', [a, moved], [moved]);
    touch('onTouchesUp', [a]);
    expect(save.mock.calls).toEqual(saved === undefined ? [] : [[saved]]);
  } finally {
    frame.mockRestore();
    act(() => view.unmount());
  }
});

test('快速不对称捏合从两指按下时的图片开始放大', () => {
  const frame = jest.spyOn(global, 'requestAnimationFrame').mockReturnValue(1);
  const { point, touch, view } = mountCategoryGesture(
    <HistoryImageGrid
      initialColumns={3}
      onColumnsChange={jest.fn()}
      data={Array.from({ length: 9 }, (_, i) => ({ profileHash: String(i) }) as HistoryItem)}
      onPressItem={jest.fn()}
      onLongPressItem={jest.fn()}
      renderItem={() => null}
      ListEmptyComponent={() => null}
      refreshing={false}
    />
  );
  try {
    const layout = view.root.findAllByProps({ index: 0 })[0].props.layout;
    const side = layout.value.grid.size;
    const a = point(0, side * 0.1, side * 0.9),
      b = point(1, side * 0.7, side * 0.9);
    touch('onTouchesDown', [a]);
    act(() => touch('onTouchesDown', [a, b], [b]));
    act(() => touch('onTouchesMove', [a, point(1, b.x, side * 1.5)]));
    expect(layout.value.pivot).toBe(0);
  } finally {
    frame.mockRestore();
    act(() => view.unmount());
  }
});

test('Android 开关历史同步时复用同一刷新控件，关闭后不能触发刷新', () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'android');
  const refresh = jest.fn();
  const grid = (onRefresh?: () => void) => (
    <HistoryImageGrid
      initialColumns={3}
      onColumnsChange={jest.fn()}
      data={[]}
      onPressItem={jest.fn()}
      onLongPressItem={jest.fn()}
      renderItem={() => null}
      ListEmptyComponent={() => null}
      refreshing={false}
      onRefresh={onRefresh}
    />
  );
  const { view, pager } = mountCategoryGesture(grid());
  const control = () => view.root.findByType('GridScroll').props.refreshControl;
  try {
    const initialScroll = view.root.findByType('GridScroll');
    const initial = control();
    expect(initial).toBeDefined();
    for (const onRefresh of [refresh, undefined]) {
      act(() =>
        view.update(
          <HistoryPageContext.Provider
            value={pager as unknown as React.ContextType<typeof HistoryPageContext>}
          >
            {grid(onRefresh)}
          </HistoryPageContext.Provider>
        )
      );
      expect(view.root.findByType('GridScroll')).toBe(initialScroll);
      expect(control().type).toBe(initial.type);
      expect(control().props.enabled).toBe(!!onRefresh);
      expect(control().props.animatedProps.current().enabled).toBe(!!onRefresh);
      expect(control().props.onRefresh).toBe(onRefresh);
    }
  } finally {
    act(() => view.unmount());
    platform.restore();
  }
});

test('Android 普通列表切换刷新能力时保持滚动容器，并尊重显式禁用', () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'android');
  const refresh = jest.fn();
  const category = (enabled?: boolean) => (
    <HistoryCategoryGesture>
      {(Scroll) => (
        <Scroll
          refreshControl={
            enabled === undefined ? undefined : (
              <RefreshControl enabled={enabled} refreshing={false} onRefresh={refresh} />
            )
          }
        />
      )}
    </HistoryCategoryGesture>
  );
  const { view, pager } = mountCategoryGesture(category());
  const control = () => view.root.findByType('GridScroll').props.refreshControl;
  try {
    const initialScroll = view.root.findByType('GridScroll');
    const initial = control();
    expect(initial).toBeDefined();
    for (const enabled of [true, false, undefined]) {
      act(() =>
        view.update(
          <HistoryPageContext.Provider
            value={pager as unknown as React.ContextType<typeof HistoryPageContext>}
          >
            {category(enabled)}
          </HistoryPageContext.Provider>
        )
      );
      expect(view.root.findByType('GridScroll')).toBe(initialScroll);
      expect(control().type).toBe(initial.type);
      expect(view.root.findByType(NativeViewGestureHandler).props.enabled).toBe(enabled === true);
      expect(control().props.animatedProps.current().enabled).toBe(enabled === true);
      expect(control().props.onRefresh).toBe(enabled === undefined ? undefined : refresh);
    }
  } finally {
    act(() => view.unmount());
    platform.restore();
  }
});
