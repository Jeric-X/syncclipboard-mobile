import { Gesture } from 'react-native-gesture-handler';
import {
  cancelAnimation,
  ReduceMotion,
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

interface Actions {
  beginPinch: (x: number, y: number, distance: number) => void;
  movePinch: (distance: number) => void;
  endPinch: () => void;
  scrollBy: (dy: number) => void;
  onSwipeDrag: (distance: number) => void;
  onSwipe: (direction: number) => void;
  armRemainingHold: (x: number, y: number) => number;
  remainingHold: (x: number, y: number, index: number) => boolean;
}

/** 从第一指落下开始旁听原生滚动。多指接管后，剩余一指从当前位置重新判定方向。 */
export function useHistoryGridTouch({
  beginPinch,
  movePinch,
  endPinch,
  scrollBy,
  onSwipe,
  onSwipeDrag,
  armRemainingHold,
  remainingHold,
}: Actions) {
  const start = useSharedValue<Sample>({ kind: 'idle' });
  const lastY = useSharedValue(0);
  const axis = useSharedValue<'none' | 'vertical' | 'horizontal'>('none');
  const owned = useSharedValue(false);
  const holdDelay = useSharedValue(0);
  const drag = useSharedValue(0);
  const active = useSharedValue(false);
  const cancelDrag = () => {
    'worklet';
    if (drag.value !== 0) {
      if (active.value) {
        onSwipeDrag(0);
      }
      drag.value = 0;
    }
  };
  const held = useSharedValue(false);
  const consumeHold = () => {
    'worklet';
    held.value = true;
    cancelDrag();
  };
  const handle = (next: Sample) => {
    'worklet';
    const previous = start.value;
    if (next.kind !== 'single') {
      cancelAnimation(holdDelay);
    }
    if (next.kind === 'pinch') {
      owned.value = true;
      cancelDrag();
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
      if (drag.value !== 0) {
        const direction = Math.abs(drag.value) >= 40 ? -Math.sign(drag.value) : 0;
        if (active.value) {
          onSwipe(direction);
        }
        drag.value = 0;
      }
      active.value = false;
      owned.value = false;
      start.value = next;
      return;
    }
    if (previous.kind !== 'single' || previous.id !== next.id) {
      held.value = false;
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
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.25) {
        axis.value = 'horizontal';
        owned.value = true;
      } else if (Math.abs(dy) > 10) {
        axis.value = 'vertical';
      }
    }
    if (axis.value === 'horizontal' && !held.value) {
      drag.value = dx;
      if (active.value) {
        onSwipeDrag(dx);
      }
    } else if (owned.value && axis.value === 'vertical') {
      scrollBy(lastY.value - next.y);
    }
    lastY.value = next.y;
  };
  const native = Gesture.Native();
  const innerScroll = Gesture.Native().simultaneousWithExternalGesture(native);
  const touch = Gesture.Manual()
    .shouldCancelWhenOutside(false)
    .simultaneousWithExternalGesture(native, innerScroll)
    .onStart(() => {
      active.value = true;
      if (drag.value !== 0) {
        onSwipeDrag(drag.value);
      }
    })
    .onTouchesDown((e, manager) => {
      if (e.allTouches.length === 1 && start.value.kind !== 'idle') {
        cancelDrag();
        handle({ kind: 'idle' });
      }
      const wasOwned = owned.value;
      handle(gridTouchSample(e.allTouches));
      if (!wasOwned && owned.value) {
        manager.activate();
      }
    })
    .onTouchesMove((e, manager) => {
      if (start.value.kind === 'idle') {
        return;
      }
      const wasOwned = owned.value;
      handle(gridTouchSample(e.allTouches));
      if (!wasOwned && owned.value) {
        manager.activate();
      }
    })
    .onTouchesUp((e, manager) => {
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
          manager.end();
        } else {
          manager.fail();
        }
      }
    })
    .onTouchesCancelled((_event, manager) => {
      if (start.value.kind === 'idle') {
        return;
      }
      const wasOwned = owned.value;
      cancelDrag();
      handle({ kind: 'idle' });
      if (wasOwned) {
        manager.end();
      } else {
        manager.fail();
      }
    })
    .onFinalize(() => {
      cancelDrag();
      handle({ kind: 'idle' });
    });
  return { touch, native, innerScroll, owned, consumeHold };
}
