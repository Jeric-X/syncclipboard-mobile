import React, { useImperativeHandle, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation,
  scrollTo,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
  type DerivedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { MIN_GRID_COLUMNS, MAX_GRID_COLUMNS } from '@/hooks/useHistoryDisplaySettings';
import type { HistoryItem } from '@/types/clipboard';

const GRID_FADE_OUT_MS = 180;
const GRID_FADE_IN_MS = 225;

export interface HistoryGridScrollRef {
  scrollToOffset: (options: { offset: number; animated?: boolean }) => void;
}

interface Props {
  initialColumns: number;
  onColumnsChange: (columns: number) => void;
  data: readonly HistoryItem[];
  activeListRef?: React.RefObject<HistoryGridScrollRef | null>;
  renderItem: (info: { item: HistoryItem }) => React.ReactNode;
  ListEmptyComponent: () => React.ReactNode;
  refreshing: boolean;
  onRefresh?: () => void;
}

interface GridLayout {
  columns: number;
  size: number;
  left: number;
  height: number;
  targetOffset: number | null;
}

function gridLayout(
  columns: number,
  currentDensity: number,
  viewport: { width: number; height: number },
  point: { index: number; xFraction: number; yFraction: number } | null,
  focus: { x: number; y: number },
  count: number
): GridLayout {
  'worklet';
  const size = viewport.width / Math.min(columns, currentDensity);
  const height = Math.ceil(count / columns) * size;
  if (!point || count === 0) {
    return { size, columns, height, left: 0, targetOffset: null };
  }

  // 手指间允许露出相邻列的一部分，左右始终有图片覆盖。结束时对齐到整列。
  const index = Math.min(count - 1, point.index);
  const x = ((index % columns) + point.xFraction) * size;
  const left = Math.max(viewport.width - columns * size, Math.min(0, focus.x - x));
  const y = (Math.floor(index / columns) + point.yFraction) * size;
  const maxOffset = Math.max(0, height - viewport.height);
  const targetOffset = Math.max(0, Math.min(maxOffset, y - focus.y));
  return { size, columns, height, left, targetOffset };
}

function GridCell({
  layout,
  index,
  children,
}: {
  layout: DerivedValue<GridLayout>;
  index: number;
  children: React.ReactNode;
}) {
  const style = useAnimatedStyle(() => {
    const { columns, size, left } = layout.value;
    return {
      left: left + (index % columns) * size,
      top: Math.floor(index / columns) * size,
      width: size,
      height: size,
    };
  });
  return <Animated.View style={[styles.cell, style]}>{children}</Animated.View>;
}

/** 双指移动时在 UI 线程计算每张图片的行、列与尺寸。只挂载视口及其前后的图片。 */
export function HistoryImageGrid({
  initialColumns,
  onColumnsChange,
  data,
  activeListRef,
  renderItem,
  ListEmptyComponent,
  refreshing,
  onRefresh,
}: Props) {
  const { width, height } = useWindowDimensions();
  const viewport = useSharedValue({ width, height });
  const density = useSharedValue(initialColumns);
  const visibleColumns = useSharedValue(initialColumns);
  const gridOpacity = useSharedValue(1);
  const measuredHeight = useSharedValue(0);
  const snapping = useSharedValue(false);
  const handoff = useSharedValue<{ target: number; from: number } | null>(null);
  const snapFinished = useSharedValue(false);
  const scrollY = useSharedValue(0);
  const scroll = useAnimatedRef<ScrollView>();
  const count = data.length;
  const anchor = useSharedValue<{
    index: number;
    xFraction: number;
    yFraction: number;
    startDensity: number;
  } | null>(null);
  const focus = useSharedValue({ x: 0, y: 0 });
  const [range, setRange] = useState({ start: 0, end: 48 });

  useImperativeHandle(
    activeListRef,
    () => ({
      scrollToOffset: ({ offset, animated = false }) =>
        scroll.current?.scrollTo({ y: offset, animated }),
    }),
    [scroll]
  );

  useAnimatedReaction(
    () => Math.ceil(density.value),
    (columns, previous) => {
      if (columns === previous || previous === null) {
        return;
      }
      if (columns === visibleColumns.value) {
        gridOpacity.value = withTiming(1, { duration: GRID_FADE_IN_MS });
        return;
      }
      gridOpacity.value = withTiming(0, { duration: GRID_FADE_OUT_MS }, (finished) => {
        if (finished) {
          visibleColumns.value = Math.ceil(density.value);
          gridOpacity.value = withTiming(1, { duration: GRID_FADE_IN_MS });
        }
      });
    }
  );

  const layout = useDerivedValue(() =>
    gridLayout(
      visibleColumns.value,
      density.value,
      viewport.value,
      anchor.value,
      focus.value,
      count
    )
  );

  const contentStyle = useAnimatedStyle(() => ({
    height: layout.value.height,
    opacity: gridOpacity.value,
  }));
  const snapSettled = useDerivedValue(
    () => snapFinished.value && visibleColumns.value === Math.ceil(density.value)
  );
  const onScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      scrollY.value = event.contentOffset.y;
    },
    onBeginDrag: (event) => {
      scrollY.value = event.contentOffset.y;
      if (!snapping.value || !anchor.value) {
        return;
      }
      snapping.value = false;
      const columns = Math.round(density.value);
      const { targetOffset } = gridLayout(
        columns,
        columns,
        viewport.value,
        anchor.value,
        focus.value,
        count
      );
      density.value = columns;
      visibleColumns.value = columns;
      gridOpacity.value = withTiming(1, { duration: GRID_FADE_IN_MS });
      if (targetOffset !== null) {
        const nativeMax = Math.max(0, measuredHeight.value - viewport.value.height);
        if (targetOffset <= nativeMax) {
          scrollTo(scroll, 0, targetOffset, false);
        } else {
          handoff.value = { target: targetOffset, from: scrollY.value };
        }
      }
      anchor.value = null;
      snapFinished.value = false;
    },
  });
  // 原生内容尚未增高时先让用户滚动，布局就绪后只校正一次并保留新拖动的位移。
  useAnimatedReaction(
    () => ({
      pending: handoff.value,
      measured: measuredHeight.value,
      height: layout.value.height,
      viewportHeight: viewport.value.height,
    }),
    ({ pending, measured, height, viewportHeight }) => {
      if (!pending) {
        return;
      }
      const maxOffset = Math.max(0, height - viewportHeight);
      const target = Math.min(maxOffset, pending.target);
      if (target > Math.max(0, measured - viewportHeight) + 1) {
        return;
      }
      handoff.value = null;
      const offset = target + scrollY.value - pending.from;
      scrollTo(scroll, 0, Math.max(0, Math.min(maxOffset, offset)), false);
    }
  );
  useAnimatedReaction(
    () => ({
      offset: layout.value.targetOffset,
      finished: snapSettled.value,
      measured: measuredHeight.value,
      actual: scrollY.value,
    }),
    ({ offset, finished, actual }) => {
      if (offset === null) {
        return;
      }
      if (Math.abs(actual - offset) > 1) {
        // 内容高度发生变化时重试，直到原生滚动事件确认已到达目标位置。
        scrollTo(scroll, 0, offset, false);
      } else if (finished) {
        anchor.value = null;
        snapFinished.value = false;
      }
    }
  );

  useAnimatedReaction(
    () => {
      const { columns, size, targetOffset } = layout.value;
      const top = Math.max(0, targetOffset ?? scrollY.value);
      // 分批更新渲染范围，单个像素的滚动或缩放不触发 React 重新渲染。
      const buffer = viewport.value.height;
      const start = Math.max(0, Math.floor((top - buffer) / size) * columns);
      const end = Math.ceil((top + 2 * buffer) / size) * columns;
      return { start: Math.floor(start / 24) * 24, end: Math.min(count, Math.ceil(end / 24) * 24) };
    },
    (next, previous) => {
      if (next.start !== previous?.start || next.end !== previous?.end) {
        scheduleOnRN(setRange, next);
      }
    }
  );

  const pinch = Gesture.Pinch()
    .enabled(count > 0)
    .onStart((event) => {
      handoff.value = null;
      snapping.value = false;
      cancelAnimation(density);
      snapFinished.value = false;
      const { columns, size, left, targetOffset } = layout.value;
      const x = Math.max(0, Math.min(columns - 0.0001, (event.focalX - left) / size));
      const y = Math.max(0, ((targetOffset ?? scrollY.value) + event.focalY) / size);
      const index = Math.min(count - 1, Math.floor(y) * columns + Math.floor(x));
      focus.value = { x: event.focalX, y: event.focalY };
      anchor.value = { index, xFraction: x % 1, yFraction: y % 1, startDensity: density.value };
    })
    .onUpdate((event) => {
      if (anchor.value) {
        focus.value = { x: event.focalX, y: event.focalY };
        density.value = Math.max(
          MIN_GRID_COLUMNS,
          Math.min(MAX_GRID_COLUMNS, anchor.value.startDensity / event.scale)
        );
      }
    })
    .onFinalize(() => {
      if (anchor.value) {
        const columns = Math.round(density.value);
        snapping.value = true;
        scheduleOnRN(onColumnsChange, columns);
        density.value = withTiming(columns, { duration: 130 }, (finished) => {
          if (finished) {
            snapFinished.value = true;
          }
        });
      }
    });

  return (
    <GestureDetector gesture={pinch}>
      <View
        style={styles.viewport}
        onStartShouldSetResponderCapture={(event) => event.nativeEvent.touches.length > 1}
        onLayout={(event) => {
          const { width, height } = event.nativeEvent.layout;
          if (width > 0 && height > 0) {
            viewport.value = { width, height };
          }
        }}
      >
        <Animated.ScrollView
          ref={scroll}
          onScroll={onScroll}
          onContentSizeChange={(_, height) => {
            measuredHeight.value = height;
          }}
          scrollEventThrottle={16}
          refreshControl={
            onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} /> : undefined
          }
        >
          {count === 0 ? (
            <ListEmptyComponent />
          ) : (
            <Animated.View style={contentStyle}>
              {data.slice(range.start, range.end).map((item, offset) => (
                <GridCell key={item.profileHash} index={range.start + offset} layout={layout}>
                  {renderItem({ item })}
                </GridCell>
              ))}
            </Animated.View>
          )}
        </Animated.ScrollView>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  viewport: { flex: 1, overflow: 'hidden' },
  cell: { position: 'absolute' },
});
