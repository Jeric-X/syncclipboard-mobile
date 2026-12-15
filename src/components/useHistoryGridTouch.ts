import {
  GestureStateManager,
  useManualGesture,
  useNativeGesture,
  type PanGesture,
} from 'react-native-gesture-handler';
import {
  cancelAnimation,
  ReduceMotion,
  useDerivedValue,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';

type Point = { id: number; x: number; y: number };
type Sample =
  | { kind: 'idle' }
  | { kind: 'single'; id: number; x: number; y: number }
  | { kind: 'pinch'; ids: string; x: number; y: number; distance: number };

/** 两端的抬指事件都可能包含刚离开的触点；按 ID 保留仍在屏幕上的手指。 */
export function gridTouchSample(all: Point[], lifted: Point[] = []): Sample {
  'worklet';
  const points = all.filter((point) => !lifted.some((up) => up.id === point.id));
  if (!points.length) {
    return { kind: 'idle' };
  }
  const [a, b] = points.sort((first, second) => first.id - second.id);
  if (!b) {
    return { kind: 'single', id: a.id, x: a.x, y: a.y };
  }
  return {
    kind: 'pinch',
    ids: a.id + ':' + b.id,
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
  };
}

/** 分页和图片列表共用同一方向阈值，按下后首次越过阈值的方向优先。 */
export function historyDragAxis(dx: number, dy: number): 'none' | 'vertical' | 'horizontal' {
  'worklet';
  const x = Math.abs(dx);
  const y = Math.abs(dy);
  if (x > 10 && x > y * 1.25) {
    return 'horizontal';
  }
  return y > 10 ? 'vertical' : 'none';
}

interface Actions {
  beginPinch: (x: number, y: number, distance: number) => void;
  movePinch: (distance: number) => void;
  endPinch: () => void;
  scrollBy: (dy: number) => void;
  pageGesture?: PanGesture;
  blockPageSwipe?: () => void;
  armRemainingHold: (x: number, y: number) => number;
  remainingHold: (x: number, y: number, index: number) => boolean;
}

/** 从第一指落下开始旁听原生滚动。多指接管后，剩余一指从当前位置重新判定方向。 */
export function useHistoryGridTouch({
  beginPinch,
  movePinch,
  endPinch,
  scrollBy,
  pageGesture,
  blockPageSwipe,
  armRemainingHold,
  remainingHold,
}: Actions) {
  const start = useSharedValue<Sample>({ kind: 'idle' });
  const lastY = useSharedValue(0);
  const axis = useSharedValue<'none' | 'vertical' | 'horizontal'>('none');
  const owned = useSharedValue(false);
  const holdDelay = useSharedValue(0);
  const consumeHold = () => {
    'worklet';
    blockPageSwipe?.();
  };
  const handle = (next: Sample) => {
    'worklet';
    const previous = start.value;
    if (next.kind !== 'single') {
      cancelAnimation(holdDelay);
    }
    if (next.kind === 'pinch') {
      owned.value = true;
      if (previous.kind !== 'pinch' || previous.ids !== next.ids) {
        start.value = next;
        beginPinch(next.x, next.y, next.distance);
      } else {
        movePinch(next.distance);
      }
      return;
    }
    if (previous.kind === 'pinch') {
      endPinch();
    }
    if (next.kind === 'idle') {
      owned.value = false;
      start.value = next;
      return;
    }
    if (previous.kind !== 'single' || previous.id !== next.id) {
      start.value = next;
      lastY.value = next.y;
      axis.value = 'none';
      if (previous.kind === 'pinch') {
        const index = armRemainingHold(next.x, next.y);
        if (index < 0) {
          return;
        }
        holdDelay.value = 0;
        holdDelay.value = withDelay(
          500,
          withTiming(1, { duration: 0 }, (finished) => {
            if (finished && remainingHold(next.x, next.y, index)) {
              consumeHold();
            }
          }),
          ReduceMotion.Never
        );
      }
      return;
    }
    const dx = next.x - previous.x;
    const dy = next.y - previous.y;
    if (Math.hypot(dx, dy) > 10) {
      cancelAnimation(holdDelay);
    }
    if (axis.value === 'none') {
      axis.value = historyDragAxis(dx, dy);
      if (axis.value === 'horizontal') {
        owned.value = true;
      }
    }
    if (owned.value && axis.value === 'vertical') {
      scrollBy(lastY.value - next.y);
    }
    lastY.value = next.y;
  };
  // 捏合后剩一指仍由网格处理，直到所有手指离开才恢复原生滚动和刷新。
  const scrollEnabled = useDerivedValue(() => !owned.value);
  const native = useNativeGesture({ enabled: scrollEnabled, simultaneousWith: pageGesture });
  const refresh = useNativeGesture({
    enabled: scrollEnabled,
    block: native,
    simultaneousWith: pageGesture,
    shouldCancelWhenOutside: false,
    disallowInterruption: true,
  });
  const touch = useManualGesture({
    shouldCancelWhenOutside: false,
    simultaneousWith: [native, refresh],
    onTouchesDown: (e) => {
      if (e.allTouches.length === 1 && start.value.kind !== 'idle') {
        handle({ kind: 'idle' });
      }
      const wasOwned = owned.value;
      handle(gridTouchSample(e.allTouches));
      if (!wasOwned && owned.value) {
        GestureStateManager.activate(e.handlerTag);
      }
    },
    onTouchesMove: (e) => {
      if (start.value.kind === 'idle') {
        return;
      }
      const wasOwned = owned.value;
      handle(gridTouchSample(e.allTouches));
      if (!wasOwned && owned.value) {
        GestureStateManager.activate(e.handlerTag);
      }
    },
    onTouchesUp: (e) => {
      const next = gridTouchSample(e.allTouches, e.changedTouches);
      const wasOwned = owned.value;
      const previous = start.value;
      if (next.kind === 'idle' && previous.kind === 'single') {
        const lifted = e.changedTouches.find((point) => point.id === previous.id);
        if (lifted) {
          handle({
            kind: 'single',
            id: lifted.id,
            x: lifted.x,
            y: lifted.y,
          });
        }
      }
      handle(next);
      if (next.kind === 'idle') {
        if (wasOwned) {
          GestureStateManager.deactivate(e.handlerTag);
        } else {
          GestureStateManager.fail(e.handlerTag);
        }
      }
    },
    onTouchesCancel: (e) => {
      if (start.value.kind === 'idle') {
        return;
      }
      const wasOwned = owned.value;
      handle({ kind: 'idle' });
      if (wasOwned) {
        GestureStateManager.deactivate(e.handlerTag);
      } else {
        GestureStateManager.fail(e.handlerTag);
      }
    },
    onFinalize: () => {
      handle({ kind: 'idle' });
    },
  });
  return { touch, native, refresh, scrollEnabled, consumeHold };
}
