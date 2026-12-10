import React, { useCallback, useContext, useImperativeHandle, useMemo, useRef } from 'react';
import {
  Platform,
  RefreshControl,
  StyleSheet,
  View,
  type ScrollView,
  type ScrollViewProps,
} from 'react-native';
import {
  Gesture,
  GestureDetector,
  createNativeWrapper,
  State,
  ScrollView as GestureScrollView,
  type TouchData,
  type GestureType,
  type GestureStateManager,
  type GestureTouchEvent,
} from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation,
  setNativeProps,
  useAnimatedRef,
  useDerivedValue,
  useAnimatedReaction,
  useAnimatedProps,
  type AnimatedRef,
  type SharedValue,
  useSharedValue,
  withClamp,
  withTiming,
} from 'react-native-reanimated';
import {
  categorySwipeDirection,
  createHistoryListPressGate,
  HistoryListPressContext,
  HistoryPageContext,
} from './historyCategorySwipe';
import { scheduleOnRN } from 'react-native-worklets';

const VELOCITY_WINDOW_MS = 48;

export const HistoryScrollView = Animated.createAnimatedComponent(GestureScrollView);
// 手势识别器跟随 React 的同步开关；动画只更新里面的刷新视图，避免覆盖识别器的 enabled。
export const HistoryRefreshControl = createNativeWrapper(
  Animated.createAnimatedComponent(RefreshControl),
  { disallowInterruption: true, shouldCancelWhenOutside: false }
);

/** Android 下拉刷新容器包在滚动视图外层，因此直接更新内部原生滚动视图。 */
export function useHistoryScrollEnabled(
  scroll: AnimatedRef<ScrollView>,
  enabled: SharedValue<boolean>
) {
  useAnimatedReaction(
    () => enabled.value,
    (next, previous) => {
      if (next !== previous && scroll()) {
        setNativeProps(scroll, { scrollEnabled: next });
      }
    }
  );
}

function HistoryListScroll({
  ref,
  dragging,
  ...props
}: React.ComponentProps<typeof GestureScrollView> & { dragging: SharedValue<boolean> }) {
  const scroll = useAnimatedRef<ScrollView>();
  useImperativeHandle(ref, () => scroll.current!, [scroll]);
  const scrollEnabled = props.scrollEnabled !== false;
  const enabled = useDerivedValue(() => scrollEnabled && !dragging.value);
  useHistoryScrollEnabled(scroll, enabled);
  const control = props.refreshControl;
  const refreshEnabled = !!control && control.props.enabled !== false;
  const refreshProps = useAnimatedProps(() => ({ enabled: refreshEnabled && !dragging.value }));
  // Android 的刷新控件是原生滚动视图的父节点，开关同步时保留它以维持手势引用和滚动位置。
  const mountRefreshControl = Platform.OS === 'android' || !!control;
  return (
    <GestureScrollView
      {...props}
      ref={scroll}
      refreshControl={
        mountRefreshControl ? (
          <HistoryRefreshControl
            {...control?.props}
            refreshing={control?.props.refreshing ?? false}
            enabled={refreshEnabled}
            animatedProps={refreshProps}
            simultaneousHandlers={props.simultaneousHandlers}
          />
        ) : undefined
      }
    />
  );
}

/** 抬起事件的 allTouches 在两个平台上都包含刚离开的触点。 */
export function remainingTouches(all: TouchData[], lifted: TouchData[]) {
  'worklet';
  return all.filter((point) => !lifted.some((up) => up.id === point.id));
}

/** 分类判定使用所属列表的触点，图片网格与缩放共享同一条事件流。 */
export function useCategorySwipe() {
  const page = useContext(HistoryPageContext);
  if (!page) {
    throw new Error('History category gestures require a history pager');
  }
  const { index, width, axis, lastIndex, selected, position, select, prepare } = page;
  const start = useSharedValue<TouchData | null>(null);
  const phase = useSharedValue<'idle' | 'holding' | 'dragging'>('idle');
  const dragging = useDerivedValue(() => phase.value === 'dragging');
  // 连划按上一笔的目标分类计页，画面从手指按下时的位置继续。
  const base = useSharedValue(index);
  const origin = useSharedValue(index);
  const translation = useSharedValue(0);
  const samples = useSharedValue<{ x: number; time: number }[]>([]);
  // 只保留抬手前一小段轨迹；停住后旧样本自然过期。
  function sampleX(x: number) {
    'worklet';
    const time = performance.now();
    const cutoff = time - VELOCITY_WINDOW_MS;
    const trail = samples.value;
    // 保留窗口左侧最近的采样点，低帧率时也能插值。
    let first = 0;
    while (first + 1 < trail.length && trail[first + 1].time <= cutoff) {
      first++;
    }
    const recent = trail.slice(first);
    recent.push({ x, time });
    samples.value = recent;
  }
  function releaseVelocity() {
    'worklet';
    const points = samples.value;
    const first = points[0];
    const last = points[points.length - 1];
    const from = Math.max(first.time, last.time - VELOCITY_WINDOW_MS);
    const elapsed = last.time - from;
    if (elapsed < 4) {
      return 0;
    }
    let startX = first.x;
    if (from > first.time) {
      const next = points[1];
      startX += ((next.x - first.x) * (from - first.time)) / (next.time - first.time);
    }
    if (startX === last.x) {
      return 0;
    }
    // 将手速换算成每秒移动的页数，保留回拖与 RTL 的方向。
    const velocity = (-axis * (last.x - startX) * 1000) / (elapsed * width);
    return Math.max(-12, Math.min(12, velocity));
  }
  function settle(target: number, velocity: number) {
    'worklet';
    selected.value = target;
    const delta = target - position.value;
    // 反向连划可能回到接收触摸的旧页面，也要提交最终分类。
    const commit = target !== index || base.value !== index || origin.value !== base.value;
    const finish = (finished?: boolean) => {
      'worklet';
      if (finished && selected.value === target && commit) {
        scheduleOnRN(select, target);
      }
    };
    if (delta === 0) {
      finish(true);
    } else {
      const distance = Math.abs(delta);
      const seconds = Math.min(
        0.32,
        (2.7 * distance) / (Math.abs(velocity) + 7 * Math.sqrt(distance))
      );
      // 三次 Hermite 插值：起点导数匹配手速，终点导数为零，整段共用一个时钟。
      const slope = (velocity * seconds) / delta;
      const easing = (t: number) => {
        'worklet';
        return t * t * (3 - 2 * t) + slope * t * (1 - t) * (1 - t);
      };
      position.value = withClamp(
        { min: 0, max: lastIndex },
        withTiming(target, { duration: seconds * 1000, easing }, finish)
      );
    }
  }
  function followFinger(dx: number) {
    'worklet';
    translation.value = dx;
    const offset = Math.max(-1, Math.min(1, dx / width));
    const lower = Math.max(0, Math.min(origin.value, base.value - 1));
    const upper = Math.min(lastIndex, Math.max(origin.value, base.value + 1));
    position.value = Math.max(lower, Math.min(upper, origin.value - axis * offset));
  }
  function reset() {
    'worklet';
    start.value = null;
    samples.value = [];
    if (phase.value !== 'idle' && selected.value === base.value) {
      settle(base.value, 0);
    }
    phase.value = 'idle';
  }
  function onDown(event: GestureTouchEvent) {
    'worklet';
    if (phase.value === 'dragging' && event.numberOfTouches > 1) {
      // 多指期间停在当前进度，剩下一指时再以当前位置重新计距。
      start.value = null;
      samples.value = [];
      return;
    }
    reset();
    if (event.numberOfTouches !== 1) {
      return;
    }
    base.value = selected.value;
    origin.value = position.value;
    translation.value = 0;
    if (origin.value !== index || base.value !== index) {
      cancelAnimation(position);
      phase.value = 'holding';
      scheduleOnRN(prepare, base.value);
    }
    start.value = event.allTouches[0];
    sampleX(start.value.absoluteX);
  }
  function onMove(event: GestureTouchEvent, manager: GestureStateManager) {
    'worklet';
    if (!start.value || event.numberOfTouches !== 1 || selected.value !== base.value) {
      return;
    }
    const point = event.allTouches[0];
    sampleX(point.absoluteX);
    const dx = point.absoluteX - start.value.absoluteX;
    const dy = Math.abs(point.absoluteY - start.value.absoluteY);
    if (phase.value !== 'dragging') {
      if (dy >= 24 && dy >= 1.35 * Math.abs(dx)) {
        start.value = null;
        translation.value = 0;
        if (phase.value === 'holding') {
          phase.value = 'idle';
          settle(base.value, 0);
        }
        return;
      }
      if (!categorySwipeDirection(dx, dy, width)) {
        if (phase.value === 'holding') {
          followFinger(dx);
        }
        return;
      }
      manager.activate();
      phase.value = 'dragging';
    }
    followFinger(dx);
  }
  function onUp(event: GestureTouchEvent, manager: GestureStateManager) {
    'worklet';
    const remaining = remainingTouches(event.allTouches, event.changedTouches);
    if (remaining.length) {
      samples.value = [];
      const point = remaining[0];
      if (remaining.length === 1) {
        const offset = phase.value !== 'idle' ? translation.value : 0;
        start.value = { ...point, absoluteX: point.absoluteX - offset };
        sampleX(point.absoluteX);
      } else {
        start.value = null;
      }
      return { remaining, claimed: false };
    }

    let claimed = phase.value === 'dragging' || event.state === State.ACTIVE;
    const end = event.changedTouches.find((point) => point.id === start.value?.id);
    if (selected.value === base.value && (phase.value !== 'idle' || end)) {
      let dx = phase.value === 'dragging' ? translation.value : 0;
      let dy = 0;
      let velocity = 0;
      if (start.value && end) {
        dx = end.absoluteX - start.value.absoluteX;
        dy = end.absoluteY - start.value.absoluteY;
        sampleX(end.absoluteX);
        velocity = releaseVelocity();
        if (phase.value !== 'idle') {
          followFinger(dx);
        }
      }
      const direction = categorySwipeDirection(dx, phase.value === 'dragging' ? 0 : dy, width);
      const target = Math.max(0, Math.min(lastIndex, base.value + axis * direction));
      // 最后一个坐标可能随抬手才送达，切页前仍须取消条目的点击。
      if (target !== base.value && !claimed) {
        manager.activate();
        claimed = true;
      }
      if (phase.value !== 'idle' || target !== base.value) {
        phase.value = 'idle';
        settle(target, velocity);
      }
    }
    start.value = null;
    samples.value = [];
    return { remaining, claimed };
  }
  return {
    width,
    onDown,
    onMove,
    onUp,
    reset,
    dragging,
  };
}

/** 纵向由原生列表处理，识别出横滑后暂时关闭滚动和下拉刷新。 */
export function HistoryCategoryGesture({
  children,
}: {
  children: (renderScrollComponent: React.FC<ScrollViewProps>) => React.ReactElement;
}) {
  const gestureRef = useRef<GestureType>(undefined);
  const { width, onDown, onMove, onUp, reset, dragging } = useCategorySwipe();
  const pressGate = useMemo(() => createHistoryListPressGate(width), [width]);
  // FlashList 会按渲染函数创建滚动组件，保持引用稳定以保留滚动位置。
  const renderScrollComponent = useCallback(
    (props: ScrollViewProps) => (
      <HistoryListScroll
        {...props}
        dragging={dragging}
        disallowInterruption={false}
        simultaneousHandlers={gestureRef}
      />
    ),
    [dragging]
  );
  const gesture = Gesture.Manual()
    .withRef(gestureRef)
    .onTouchesDown(onDown)
    .onTouchesMove(onMove)
    .onTouchesUp((event, manager) => {
      const { remaining, claimed } = onUp(event, manager);
      if (remaining.length > 0) {
        return;
      }
      if (claimed) {
        manager.end();
      } else {
        manager.fail();
      }
    })
    .onFinalize(reset);
  return (
    <GestureDetector gesture={gesture}>
      <View
        style={StyleSheet.absoluteFill}
        collapsable={false}
        onTouchStart={pressGate.onTouchStart}
        onTouchMove={pressGate.onTouchMove}
        onTouchCancel={pressGate.onTouchCancel}
      >
        <HistoryListPressContext.Provider value={pressGate.allowsPress}>
          {children(renderScrollComponent)}
        </HistoryListPressContext.Provider>
      </View>
    </GestureDetector>
  );
}
