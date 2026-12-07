import React, { useImperativeHandle, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Easing,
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
import {
  layerPosition,
  matchingIndex,
  gridGeometry,
  gridPosition,
  trackOutsideBand,
} from './historyGridMotion';

const SCALE_TOLERANCE = 0.015;
const FOCUS_TOLERANCE = 2;

export interface HistoryGridScrollRef {
  scrollToOffset: (options: { offset: number; animated?: boolean }) => void;
}

interface Props {
  initialColumns: number;
  onColumnsChange: (columns: number) => void;
  data: readonly HistoryItem[];
  activeListRef?: React.RefObject<HistoryGridScrollRef | null>;
  renderItem: (info: { item: HistoryItem; transitionOnly?: boolean }) => React.ReactNode;
  ListEmptyComponent: () => React.ReactNode;
  refreshing: boolean;
  onRefresh?: () => void;
}

type GridLayout = ReturnType<typeof gridGeometry>;
type LayerLayout = {
  grid: GridLayout;
  baseColumns: number;
  pivot: number;
  origin: { x: number; y: number };
  count: number;
};
type GridAnchor = {
  xFraction: number;
  index: number;
  yFraction: number;
  startDensity: number;
  startScale: number;
};

function anchoredOffset(
  grid: GridLayout,
  anchor: GridAnchor,
  focusY: number,
  viewportHeight: number,
  count: number
) {
  'worklet';
  const point = gridPosition(grid, Math.min(count - 1, anchor.index));
  const y = point.y + anchor.yFraction * grid.size - focusY;
  return Math.max(0, Math.min(Math.max(0, grid.height - viewportHeight), y));
}

function GridCell({
  layout,
  overlay = false,
  index,
  children,
}: {
  layout: DerivedValue<LayerLayout>;
  overlay?: boolean;
  index: number;
  children: React.ReactNode;
}) {
  const style = useAnimatedStyle(() => {
    const { grid, baseColumns, pivot, origin, count } = layout.value;
    const otherColumns = baseColumns === grid.lower ? grid.upper : grid.lower;
    const columns = overlay ? otherColumns : baseColumns;
    const point = layerPosition(grid, columns, index, pivot, origin);
    const { size, progress } = grid;
    let opacity = 1;
    if (overlay) {
      const under = matchingIndex(index, columns, baseColumns, pivot, count);
      const blend = otherColumns === grid.upper ? progress : 1 - progress;
      opacity = under < 0 ? 1 : blend * blend * (3 - 2 * blend);
      if (under === index) {
        opacity = 0;
      }
    }
    return {
      opacity,
      left: point.x,
      top: point.y,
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
  const pinchActive = useSharedValue(false);
  const baseParity = useSharedValue(initialColumns % 2);
  const logScale = useSharedValue(0);
  const measuredHeight = useSharedValue(0);
  const snapPhase = useSharedValue<'idle' | 'animating' | 'aligning'>('idle');
  const handoff = useSharedValue<{ target: number; from: number } | null>(null);
  const scrollY = useSharedValue(0);
  const scroll = useAnimatedRef<ScrollView>();
  const count = data.length;
  const anchor = useSharedValue<GridAnchor | null>(null);
  const focusY = useSharedValue(0);
  const focusX = useSharedValue(0);
  const [showOverlay, setShowOverlay] = useState(false);
  const [range, setRange] = useState({ start: 0, end: 48 });

  useImperativeHandle(
    activeListRef,
    () => ({
      scrollToOffset: ({ offset, animated = false }) =>
        scroll.current?.scrollTo({ y: offset, animated }),
    }),
    [scroll]
  );

  const layout = useDerivedValue(() => gridGeometry(viewport.value.width, density.value, count));
  const layers = useDerivedValue(() => {
    const grid = layout.value;
    const pivot = Math.max(0, Math.min(count - 1, anchor.value?.index ?? 0));
    const origin = gridPosition(grid, pivot);
    if (anchor.value && grid.lower !== grid.upper) {
      const leftSlots = Math.max(pivot % grid.lower, pivot % grid.upper);
      const rightSlots = Math.max(
        grid.lower - (pivot % grid.lower),
        grid.upper - (pivot % grid.upper)
      );
      const margin = Math.min(grid.progress, 1 - grid.progress) * viewport.value.width;
      const minX = Math.max(viewport.value.width - rightSlots * grid.size, origin.x - margin);
      const maxX = Math.min(leftSlots * grid.size, origin.x + margin);
      origin.x = Math.max(minX, Math.min(maxX, focusX.value - anchor.value.xFraction * grid.size));
    }
    const baseColumns = grid.lower % 2 === baseParity.value ? grid.lower : grid.upper;
    return { grid, baseColumns, origin, pivot, count };
  });
  const target = useDerivedValue(() => {
    if (!anchor.value || count === 0) {
      return null;
    }
    return anchoredOffset(layout.value, anchor.value, focusY.value, viewport.value.height, count);
  });
  const contentStyle = useAnimatedStyle(() => ({ height: layout.value.height }));
  const onScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      scrollY.value = event.contentOffset.y;
    },
    onBeginDrag: (event) => {
      scrollY.value = event.contentOffset.y;
      if (snapPhase.value === 'idle' || !anchor.value) {
        return;
      }
      snapPhase.value = 'idle';
      const columns = Math.round(density.value);
      const grid = gridGeometry(viewport.value.width, columns, count);
      const targetOffset = anchoredOffset(
        grid,
        anchor.value,
        focusY.value,
        viewport.value.height,
        count
      );
      density.value = columns;
      const nativeMax = Math.max(0, measuredHeight.value - viewport.value.height);
      if (targetOffset <= nativeMax) {
        scrollTo(scroll, 0, targetOffset, false);
      } else {
        handoff.value = { target: targetOffset, from: scrollY.value };
      }
      scheduleOnRN(setShowOverlay, false);
      anchor.value = null;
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
      offset: target.value,
      finished: snapPhase.value === 'aligning',
      measured: measuredHeight.value,
      actual: scrollY.value,
    }),
    ({ offset, finished, actual }) => {
      if (offset === null && !finished) {
        return;
      }
      const needsScroll = offset !== null && Math.abs(actual - offset) > 1;
      if (needsScroll) {
        // 内容高度发生变化时重试，直到原生滚动事件确认已到达目标位置。
        scrollTo(scroll, 0, offset, false);
      } else if (finished) {
        snapPhase.value = 'idle';
        scheduleOnRN(setShowOverlay, false);
        anchor.value = null;
      }
    }
  );

  useAnimatedReaction(
    () => {
      const { grid, pivot, origin } = layers.value;
      const top = Math.max(0, target.value ?? scrollY.value);
      const buffer = viewport.value.height;
      const firstRow = Math.floor((top - buffer - origin.y) / grid.size);
      const lastRow = Math.ceil((top + 2 * buffer - origin.y) / grid.size);
      const lowerRow = Math.floor(pivot / grid.lower);
      const upperRow = Math.floor(pivot / grid.upper);
      const start = Math.max(
        0,
        Math.min((lowerRow + firstRow) * grid.lower, (upperRow + firstRow) * grid.upper)
      );
      const end = Math.max(
        0,
        Math.max((lowerRow + lastRow) * grid.lower, (upperRow + lastRow) * grid.upper)
      );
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
      snapPhase.value = 'idle';
      cancelAnimation(density);
      const grid = layout.value;
      const y = (target.value ?? scrollY.value) + event.focalY;
      const col = Math.max(0, Math.min(grid.lower - 1, Math.floor(event.focalX / grid.size)));
      const row = Math.max(0, Math.floor(y / grid.size));
      // 吸附中重新捏合，沿用当前格子的映射以保持画面连续。
      const index = anchor.value?.index ?? Math.min(count - 1, row * grid.lower + col);
      const origin = anchor.value ? layers.value.origin : gridPosition(grid, index);
      if (!anchor.value) {
        // 先保留已显示的格子，过渡层加载时也能看到原图。
        baseParity.value = grid.lower % 2;
      }
      scheduleOnRN(setShowOverlay, true);
      focusX.value = event.focalX;
      pinchActive.value = true;
      focusY.value = event.focalY;
      logScale.value = 0;
      anchor.value = {
        index,
        xFraction: (event.focalX - origin.x) / grid.size,
        yFraction: (y - origin.y) / grid.size,
        startDensity: density.value,
        startScale: event.scale,
      };
    })
    .onUpdate((event) => {
      if (!pinchActive.value || !anchor.value) {
        return;
      }
      focusX.value = trackOutsideBand(focusX.value, event.focalX, FOCUS_TOLERANCE);
      focusY.value = trackOutsideBand(focusY.value, event.focalY, FOCUS_TOLERANCE);
      const input = Math.log(event.scale / anchor.value.startScale);
      const next = trackOutsideBand(logScale.value, input, SCALE_TOLERANCE);
      logScale.value = next;
      density.value = Math.max(
        MIN_GRID_COLUMNS,
        Math.min(MAX_GRID_COLUMNS, anchor.value.startDensity / Math.exp(next))
      );
    })
    .onFinalize(() => {
      if (!pinchActive.value) {
        return;
      }
      pinchActive.value = false;
      const columns = Math.round(density.value);
      snapPhase.value = 'animating';
      scheduleOnRN(onColumnsChange, columns);
      density.value = withTiming(
        columns,
        { duration: 200, easing: Easing.out(Easing.cubic) },
        (finished) => {
          if (finished) {
            snapPhase.value = 'aligning';
          }
        }
      );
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
                <GridCell key={item.profileHash} index={range.start + offset} layout={layers}>
                  {renderItem({ item })}
                </GridCell>
              ))}
              {showOverlay && (
                <View
                  pointerEvents="none"
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                  style={StyleSheet.absoluteFill}
                >
                  {data.slice(range.start, range.end).map((item, offset) => (
                    <GridCell
                      overlay
                      key={item.profileHash}
                      index={range.start + offset}
                      layout={layers}
                    >
                      {renderItem({ item, transitionOnly: true })}
                    </GridCell>
                  ))}
                </View>
              )}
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
