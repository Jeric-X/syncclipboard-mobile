import { createContext } from 'react';
import type { GestureResponderEvent } from 'react-native';
import type { SharedValue } from 'react-native-reanimated';

export interface HistoryPageState {
  index: number;
  width: number;
  lastIndex: number;
  axis: number;
  selected: SharedValue<number>;
  position: SharedValue<number>;
  select: (index: number) => void;
  prepare: (index: number) => void;
}

export const HistoryPageContext = createContext<HistoryPageState | null>(null);

/** 松手时按净位移切换分类，允许横滑带有自然的纵向偏移。 */
export function categorySwipeDirection(x: number, y: number, width: number) {
  'worklet';
  const distance = Math.abs(x);
  const minimum = Math.max(24, Math.min(40, width * 0.08));
  if (distance < minimum || distance < 1.25 * Math.abs(y)) {
    return 0;
  }
  return x < 0 ? 1 : -1;
}

export const HistoryListPressContext = createContext<(event: GestureResponderEvent) => boolean>(
  () => true
);

/** 一轮触摸只有一次点击资格；第二指或横拖使其作废，直到下一次单指按下。 */
export function createHistoryListPressGate(width: number) {
  let start: { x: number; y: number } | null = null;
  function inspect(x: number, y: number) {
    if (start && categorySwipeDirection(x - start.x, y - start.y, width)) {
      start = null;
    }
  }
  return {
    onTouchStart({ nativeEvent }: GestureResponderEvent) {
      const touches = nativeEvent.touches;
      start = touches.length === 1 ? { x: touches[0].pageX, y: touches[0].pageY } : null;
    },
    onTouchMove({ nativeEvent }: GestureResponderEvent) {
      if (start) {
        inspect(nativeEvent.pageX, nativeEvent.pageY);
      }
    },
    onTouchCancel() {
      start = null;
    },
    allowsPress({ nativeEvent }: GestureResponderEvent) {
      // 无障碍激活没有触摸序列。Android 的最后一个横移坐标可能只随点击送达。
      if (!nativeEvent.changedTouches?.length) {
        return true;
      }
      inspect(nativeEvent.pageX, nativeEvent.pageY);
      return start !== null;
    },
  };
}
