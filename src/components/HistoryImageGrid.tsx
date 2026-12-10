import React, { memo, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Platform, type ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import {
  Gesture,
  GestureDetector,
  type GestureType,
  type TouchData,
} from 'react-native-gesture-handler';
import Animated, {
  Easing,
  cancelAnimation,
  scrollTo,
  useAnimatedProps,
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
  layerCoverage,
  matchingIndex,
  gridMotionOrigins,
  leftAlignedGridOrigins,
  anchoredOffset,
  gridViewportOffset,
  gridHitShift,
  type GridHitLayout,
  gridTapIndex,
  gridGeometry,
  gridPosition,
  gridPinchAnchor,
  gridAnchorPosition,
  scrollThumbnailWindow,
  smoothPinchSample,
  trackOutsideBand,
} from './historyGridMotion';
import {
  HistoryRefreshControl,
  HistoryScrollView,
  useCategorySwipe,
  useHistoryScrollEnabled,
} from './HistoryCategoryGesture';
import { HISTORY_TILE_PADDING, HistoryThumbnailFrame } from './HistoryImageTile';

const SCALE_TOLERANCE = 0.015;
const FOCUS_TOLERANCE = 2;

export interface HistoryGridScrollRef {
  scrollToOffset: (options: { offset: number; animated?: boolean }) => void;
}

interface Props {
  trackVisibleImages?: boolean;
  initialColumns: number;
  onColumnsChange: (columns: number) => void;
  data: readonly HistoryItem[];
  onPressItem: (item: HistoryItem) => void;
  onLongPressItem: (item: HistoryItem) => void;
  activeListRef?: React.RefObject<HistoryGridScrollRef | null>;
  renderItem: (info: {
    item: HistoryItem;
    transitionOnly?: boolean;
    visible?: boolean;
  }) => React.ReactNode;
  ListEmptyComponent: () => React.ReactNode;
  refreshing: boolean;
  onRefresh?: () => void;
}

type GridLayout = ReturnType<typeof gridGeometry>;
type LayerLayout = {
  grid: GridLayout;
  baseColumns: number;
  pivot: number;
  origins: ReturnType<typeof gridMotionOrigins>;
  count: number;
};
type GridAnchor = ReturnType<typeof gridPinchAnchor> & {
  contentHeight: number;
  startDensity: number;
  startSpan: number;
};

function pinchSample([first, second]: TouchData[]) {
  'worklet';
  return {
    span: Math.max(1, Math.hypot(first.x - second.x, first.y - second.y)),
    focalX: (first.x + second.x) / 2,
    focalY: (first.y + second.y) / 2,
  };
}

export const GridCell = memo(function GridCell({
  layout,
  overlay = false,
  index,
  item,
  renderItem,
}: {
  layout: DerivedValue<LayerLayout>;
  overlay?: boolean;
  index: number;
  item: HistoryItem;
  renderItem: Props['renderItem'];
}) {
  const style = useAnimatedStyle(() => {
    const { grid, baseColumns, pivot, origins, count } = layout.value;
    const otherColumns = baseColumns === grid.lower ? grid.upper : grid.lower;
    const columns = overlay ? otherColumns : baseColumns;
    const origin = columns === grid.lower ? origins.lower : origins.upper;
    const otherOrigin = otherColumns === grid.lower ? origins.lower : origins.upper;
    const point = layerPosition(grid, columns, index, pivot, origin);
    const { size, progress } = grid;
    const blend = otherColumns === grid.upper ? progress : 1 - progress;
    const weight = blend * blend * (3 - 2 * blend);
    let opacity = overlay ? weight : 1;
    if (overlay && weight > 0) {
      const base = layerPosition(
        grid,
        baseColumns,
        index,
        pivot,
        baseColumns === grid.lower ? origins.lower : origins.upper
      );
      // 同一张图已在底层完整呈现，避免新图层加载占位符遮住它。
      if (base.x === point.x && base.y === point.y) {
        opacity = 0;
      }
    } else if (!overlay && weight > 0) {
      const aligned = origin.x === otherOrigin.x && origin.y === otherOrigin.y;
      const coverage = aligned
        ? Number(matchingIndex(index, columns, otherColumns, pivot, count) >= 0)
        : layerCoverage(point, size, otherColumns, pivot, otherOrigin, count);
      opacity = 1 - weight * (1 - coverage);
    }
    return {
      opacity,
      left: point.x,
      top: point.y,
      width: size,
      height: size,
    };
  });
  return (
    <Animated.View style={[styles.cell, style]}>
      {renderItem({ item, transitionOnly: true })}
    </Animated.View>
  );
});

const GridTarget = memo(function GridTarget({
  layout,
  index,
  visible,
  item,
  renderItem,
}: {
  layout: DerivedValue<GridHitLayout>;
  index: number;
  visible: boolean;
  item: HistoryItem;
  renderItem: Props['renderItem'];
}) {
  const style = useAnimatedStyle(() => {
    const { columns, size, shiftY } = layout.value;
    return {
      left: (index % columns) * size,
      top: Math.floor(index / columns) * size + shiftY,
      width: size,
      height: size,
    };
  });
  return (
    <Animated.View style={[styles.cell, style]}>{renderItem({ item, visible })}</Animated.View>
  );
});

/** 附近新挂载的图片按此刻的格宽解码；已经挂载的图片在松手前复用原尺寸。 */
export function GridThumbnailFrame({
  liveSide,
  settledSide,
  children,
}: {
  liveSide: Pick<DerivedValue<number>, 'value'>;
  settledSide: Pick<DerivedValue<number>, 'value'>;
  children: React.ReactNode;
}) {
  const decodeSide = useSharedValue(0);
  useAnimatedReaction(
    () => settledSide.value,
    (side) => {
      if (side > 0) {
        decodeSide.value = side;
      } else if (decodeSide.value === 0) {
        decodeSide.value = liveSide.value;
      }
    }
  );
  const style = useAnimatedStyle(() => {
    const size = decodeSide.value || liveSide.value;
    return { width: size, height: size, transform: [{ scale: liveSide.value / size }] };
  });
  return <Animated.View style={style}>{children}</Animated.View>;
}

/** 双指移动时在 UI 线程计算每张图片的行、列与尺寸。只挂载视口及其前后的图片。 */
export function HistoryImageGrid({
  trackVisibleImages = false,
  initialColumns,
  onColumnsChange,
  onPressItem,
  onLongPressItem,
  data,
  activeListRef,
  renderItem,
  ListEmptyComponent,
  refreshing,
  onRefresh,
}: Props) {
  const { width, height } = useWindowDimensions();
  const { onDown, onMove, onUp, reset, dragging } = useCategorySwipe();
  const viewport = useSharedValue({ width, height, measured: false });
  const density = useSharedValue(initialColumns);
  const touchGestureRef = useRef<GestureType>(undefined);
  const ownsScroll = useSharedValue(false);
  const scrollEnabled = useDerivedValue(() => !ownsScroll.value && !dragging.value);
  const canRefresh = onRefresh !== undefined;
  // Android 的刷新控件包在原生滚动视图外面，保持它挂载才能保留手势绑定和滚动位置。
  const mountRefreshControl = Platform.OS === 'android' || canRefresh;
  const refreshProps = useAnimatedProps(() => ({ enabled: canRefresh && scrollEnabled.value }));
  const remainingY = useSharedValue<number | null>(null);
  const lastMidpointY = useSharedValue(0);
  const pendingPinch = useSharedValue<ReturnType<typeof pinchSample> | null>(null);
  const pinchActive = useSharedValue(false);
  const baseParity = useSharedValue(initialColumns % 2);
  const input = useSharedValue({ y: 0, logScale: 0 });
  const snapColumns = useSharedValue(initialColumns);
  const reanchor = useSharedValue(0);
  const logScale = useSharedValue(0);
  const measuredHeight = useSharedValue(0);
  const snapPhase = useSharedValue<'idle' | 'animating' | 'aligning'>('idle');
  const handoff = useSharedValue<{ target: number; from: number } | null>(null);
  const scrollY = useSharedValue(0);
  const preloadLead = useSharedValue(height);
  const scroll = useAnimatedRef<ScrollView>();
  useHistoryScrollEnabled(scroll, scrollEnabled);
  const count = data.length;
  const anchor = useSharedValue<GridAnchor | null>(null);
  const focusY = useSharedValue(0);
  const [showOverlay, setShowOverlay] = useState(false);
  const [range, setRange] = useState({
    start: 0,
    end: 48,
    hitStart: 0,
    hitEnd: 48,
    visibleStart: 0,
    visibleEnd: 0,
  });

  useImperativeHandle(
    activeListRef,
    () => ({
      scrollToOffset: ({ offset, animated = false }) =>
        scroll.current?.scrollTo({ y: offset, animated }),
    }),
    [scroll]
  );

  const layout = useDerivedValue(() => gridGeometry(viewport.value.width, density.value, count));
  const thumbnailSide = useDerivedValue(() =>
    Math.max(1, layout.value.size - 2 * HISTORY_TILE_PADDING)
  );
  const settledSide = useDerivedValue(() => (anchor.value ? 0 : thumbnailSide.value));
  const renderThumbnailFrame = useCallback(
    (image: React.ReactNode) => (
      <GridThumbnailFrame liveSide={thumbnailSide} settledSide={settledSide}>
        {image}
      </GridThumbnailFrame>
    ),
    [thumbnailSide, settledSide]
  );
  const layers = useDerivedValue(() => {
    const grid = layout.value;
    const pivot = Math.max(0, Math.min(count - 1, anchor.value?.index ?? 0));
    const origin = anchor.value
      ? gridAnchorPosition(grid, pivot, anchor.value.start)
      : gridPosition(grid, pivot);
    const baseColumns = grid.lower % 2 === baseParity.value ? grid.lower : grid.upper;
    const origins = gridMotionOrigins(grid, origin, anchor.value?.start, reanchor.value);
    return {
      grid,
      baseColumns,
      origins: leftAlignedGridOrigins(grid, pivot, origins),
      pivot,
      count,
    };
  });
  // 由同一组缩略图绘制手势及普通滚动，原生滚动交接无需重新挂载图片。
  const displayOffset = useDerivedValue(() =>
    gridViewportOffset(
      layout.value,
      anchor.value,
      focusY.value,
      viewport.value.height,
      scrollY.value,
      count,
      handoff.value
    )
  );
  // 单指滚动交给原生 ScrollView。只有捏合或交接时才补偿视觉层和滚动位置之差。
  const visualShift = useDerivedValue(() => {
    if (!anchor.value && !handoff.value) {
      return 0;
    }
    return scrollY.value - displayOffset.value;
  });
  const viewportLayerStyle = useAnimatedStyle(() => ({
    height: Math.max(layout.value.height, viewport.value.height),
    transform: [{ translateY: visualShift.value }],
  }));
  const target = useDerivedValue(() => {
    if (!anchor.value || count === 0) {
      return null;
    }
    if (snapPhase.value !== 'aligning') {
      return null;
    }
    return displayOffset.value;
  });
  const hitColumns = useDerivedValue(() =>
    pinchActive.value ? Math.round(density.value) : snapColumns.value
  );
  const hitGrid = useDerivedValue(() =>
    gridGeometry(viewport.value.width, hitColumns.value, count)
  );
  const hitSize = useDerivedValue(() => hitGrid.value.size);
  const hitShift = useDerivedValue(() => {
    const focal = pinchActive.value ? focusY.value : input.value.y;
    return gridHitShift(
      hitGrid.value,
      anchor.value,
      focal,
      viewport.value.height,
      scrollY.value,
      count,
      handoff.value
    );
  });
  // 普通滚动由 ScrollView 移动整层；数值不变时，不向每个格子发布新布局。
  const hitLayout = useDerivedValue<GridHitLayout>(() => ({
    columns: hitColumns.value,
    size: hitSize.value,
    shiftY: hitShift.value,
  }));
  const contentStyle = useAnimatedStyle(() => {
    if (anchor.value) {
      const targetGrid = gridGeometry(viewport.value.width, snapColumns.value, count);
      return {
        height: Math.max(anchor.value.contentHeight, targetGrid.height, viewport.value.height),
      };
    }
    return { height: Math.max(layout.value.height, viewport.value.height) };
  });
  const onScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      const offset = event.contentOffset.y;
      if (!anchor.value) {
        const height = viewport.value.height;
        const delta = offset - scrollY.value;
        preloadLead.value = Math.max(-height, Math.min(height, preloadLead.value + delta));
      }
      scrollY.value = offset;
    },
    onBeginDrag: (event) => {
      scrollY.value = event.contentOffset.y;
      if (snapPhase.value === 'idle' || !anchor.value) {
        return;
      }
      snapPhase.value = 'idle';
      focusY.value = input.value.y;
      const columns = snapColumns.value;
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
        scrollY.value = targetOffset;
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
      const destination = Math.max(0, Math.min(maxOffset, offset));
      scrollTo(scroll, 0, destination, false);
      scrollY.value = destination;
    }
  );
  useAnimatedReaction(
    () => ({
      offset: target.value,
      finished: snapPhase.value === 'aligning' && focusY.value === input.value.y,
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
      const { grid, pivot, origins } = layers.value;
      const top = Math.max(0, displayOffset.value);
      const buffer = viewport.value.height;
      let visual;
      if (anchor.value) {
        const first = (columns: number, originY: number) =>
          (Math.floor(pivot / columns) + Math.floor((top - buffer - originY) / grid.size)) *
          columns;
        const last = (columns: number, originY: number) =>
          (Math.floor(pivot / columns) + Math.ceil((top + 2 * buffer - originY) / grid.size)) *
          columns;
        const start = Math.max(
          0,
          Math.min(first(grid.lower, origins.lower.y), first(grid.upper, origins.upper.y))
        );
        const end = Math.max(
          0,
          Math.max(last(grid.lower, origins.lower.y), last(grid.upper, origins.upper.y))
        );
        visual = {
          start: Math.floor(start / 24) * 24,
          end: Math.min(count, Math.ceil(end / 24) * 24),
        };
      } else {
        visual = scrollThumbnailWindow(
          top,
          buffer,
          grid.size,
          grid.lower,
          count,
          preloadLead.value
        );
      }
      const hit = hitLayout.value;
      const hitTop = scrollY.value - hit.shiftY;
      const firstHit = Math.max(0, Math.floor((hitTop - buffer) / hit.size) * hit.columns);
      const lastHit = Math.ceil((hitTop + 2 * buffer) / hit.size) * hit.columns;
      // 缓冲区仅用于绘制。列数过渡结束、原生视口已有尺寸时才启动可见行的下载。
      const settled = trackVisibleImages && viewport.value.measured && !anchor.value;
      return {
        ...visual,
        visibleStart: settled ? Math.max(0, Math.floor(hitTop / hit.size) * hit.columns) : 0,
        visibleEnd: settled
          ? Math.min(count, Math.ceil((hitTop + buffer) / hit.size) * hit.columns)
          : 0,
        hitStart: Math.floor(firstHit / 24) * 24,
        hitEnd: Math.min(count, Math.ceil(lastHit / 24) * 24),
      };
    },
    (next, previous) => {
      if (
        next.start !== previous?.start ||
        next.end !== previous?.end ||
        next.hitStart !== previous?.hitStart ||
        next.visibleStart !== previous?.visibleStart ||
        next.visibleEnd !== previous?.visibleEnd ||
        next.hitEnd !== previous?.hitEnd
      ) {
        scheduleOnRN(setRange, next);
      }
    }
  );

  const pinchGeneration = useSharedValue(0);
  useEffect(
    () => () => {
      pinchGeneration.value += 1;
    },
    [pinchGeneration]
  );
  function startPinch({ focalX, focalY, span }: ReturnType<typeof pinchSample>) {
    'worklet';
    pendingPinch.value = null;
    const y = displayOffset.value + focalY;
    handoff.value = null;
    snapPhase.value = 'idle';
    cancelAnimation(density);
    const grid = layout.value;
    const { pivot, origins } = layers.value;
    const hit = gridPinchAnchor(grid, pivot, origins.lower, focalX, y, count, origins.upper);
    reanchor.value = 1;
    reanchor.value = withTiming(0, { duration: 160, easing: Easing.out(Easing.cubic) });
    if (!anchor.value) {
      // 先保留已显示的格子，过渡层加载时也能看到原图。
      baseParity.value = grid.lower % 2;
    }
    scheduleOnRN(setShowOverlay, true);
    pinchActive.value = true;
    focusY.value = focalY;
    input.value = { y: focalY, logScale: 0 };
    logScale.value = 0;
    anchor.value = {
      ...hit,
      contentHeight: Math.max(measuredHeight.value, viewport.value.height),
      startDensity: density.value,
      startSpan: span,
    };
    const generation = ++pinchGeneration.value;
    let lastFrame = performance.now();
    const followInput = () => {
      if (!pinchActive.value || !anchor.value || generation !== pinchGeneration.value) {
        return;
      }
      const now = performance.now();
      const elapsed = now - lastFrame;
      lastFrame = now;
      const target = input.value;
      focusY.value = smoothPinchSample(focusY.value, target.y, FOCUS_TOLERANCE, elapsed);
      const next = smoothPinchSample(logScale.value, target.logScale, SCALE_TOLERANCE, elapsed);
      logScale.value = next;
      density.value = Math.max(
        MIN_GRID_COLUMNS,
        Math.min(MAX_GRID_COLUMNS, anchor.value.startDensity / Math.exp(next))
      );
      requestAnimationFrame(followInput);
    };
    requestAnimationFrame(followInput);
  }
  function finishPinch() {
    'worklet';
    if (!pinchActive.value) {
      return;
    }
    pinchActive.value = false;
    const intended = anchor.value
      ? anchor.value.startDensity / Math.exp(input.value.logScale)
      : density.value;
    const columns = Math.max(MIN_GRID_COLUMNS, Math.min(MAX_GRID_COLUMNS, Math.round(intended)));
    if (columns !== snapColumns.value) {
      snapColumns.value = columns;
      scheduleOnRN(onColumnsChange, columns);
    }
    snapPhase.value = 'animating';
    const timing = { duration: 200, easing: Easing.out(Easing.cubic) };
    focusY.value = withTiming(input.value.y, timing);
    density.value = withTiming(columns, timing, (finished) => {
      if (finished) {
        snapPhase.value = 'aligning';
      }
    });
  }

  const pinch = Gesture.Manual()
    .withRef(touchGestureRef)
    .onTouchesDown((event, manager) => {
      onDown(event);
      if (count > 0 && event.numberOfTouches >= 2 && !dragging.value) {
        manager.activate();
        ownsScroll.value = true;
        remainingY.value = null;
        if (event.numberOfTouches === 2 && !pinchActive.value) {
          const sample = pinchSample(event.allTouches);
          pendingPinch.value = sample;
          lastMidpointY.value = sample.focalY;
        }
      }
    })
    .onTouchesMove((event, manager) => {
      onMove(event, manager);
      if (dragging.value) {
        return;
      }
      if (event.numberOfTouches === 1 && remainingY.value !== null) {
        const y = event.allTouches[0].y;
        const delta = remainingY.value - y;
        remainingY.value = y;
        if (anchor.value) {
          // 吸附期间接着拖动，保持缩放锚点与手指的相对位置。
          cancelAnimation(focusY);
          focusY.value -= delta;
          input.value = { ...input.value, y: focusY.value };
        } else {
          const offset = Math.max(
            0,
            Math.min(layout.value.height - viewport.value.height, scrollY.value + delta)
          );
          scrollTo(scroll, 0, offset, false);
          scrollY.value = offset;
        }
        return;
      }
      if (event.numberOfTouches !== 2) {
        return;
      }
      const { span, focalY } = pinchSample(event.allTouches);
      // 双指平移不滚动列表。再次改变间距时只跟随本帧的焦点位移。
      const shift = focalY - lastMidpointY.value;
      lastMidpointY.value = focalY;
      const initial = pendingPinch.value;
      if (initial !== null) {
        if (Math.abs(Math.log(span / initial.span)) <= SCALE_TOLERANCE) {
          return;
        }
        startPinch(initial);
      }
      if (!pinchActive.value || !anchor.value) {
        return;
      }
      const previous = input.value;
      const next = trackOutsideBand(
        previous.logScale,
        Math.log(span / anchor.value.startSpan),
        SCALE_TOLERANCE
      );
      if (next !== previous.logScale) {
        input.value = {
          y: previous.y + shift,
          logScale: next,
        };
      }
    })
    .onTouchesUp((event, manager) => {
      const { remaining } = onUp(event, manager);
      if (remaining.length === 2 && ownsScroll.value && !dragging.value) {
        const sample = pinchSample(remaining);
        lastMidpointY.value = sample.focalY;
        if (pinchActive.value) {
          startPinch(sample);
        } else {
          pendingPinch.value = sample;
        }
      }
      if (remaining.length < 2 && (pinchActive.value || pendingPinch.value !== null)) {
        pendingPinch.value = null;
        finishPinch();
        remainingY.value = remaining[0]?.y ?? null;
      }
      if (!remaining.length) {
        manager.end();
      }
    })
    .onFinalize(() => {
      reset();
      pendingPinch.value = null;
      finishPinch();
      ownsScroll.value = false;
      remainingY.value = null;
    });

  const pressed = useRef<HistoryItem | undefined>(undefined);
  const rememberItem = (index: number) => {
    pressed.current = data[index];
  };
  const activateItem = (longPress: boolean) => {
    const hash = pressed.current?.profileHash;
    pressed.current = undefined;
    const item = data.find((entry) => entry.profileHash === hash);
    if (item) {
      (longPress ? onLongPressItem : onPressItem)(item);
    }
  };
  const touchDown: NonNullable<ReturnType<typeof Gesture.Tap>['handlers']['onTouchesDown']> = (
    event,
    manager
  ) => {
    'worklet';
    if (event.numberOfTouches !== 1 || pinchActive.value || dragging.value) {
      manager.fail();
      return;
    }
    const point = event.allTouches[0];
    const index = gridTapIndex(hitLayout.value, point.x, point.y, scrollY.value, count);
    if (index < 0) {
      manager.fail();
      return;
    }
    scheduleOnRN(rememberItem, index);
  };
  const tap = Gesture.Tap()
    .maxDistance(10)
    .onTouchesDown(touchDown)
    .onEnd((_event, success) => {
      if (success && !ownsScroll.value && !dragging.value) {
        scheduleOnRN(activateItem, false);
      }
    });
  const hold = Gesture.LongPress()
    .maxDistance(10)
    .onTouchesDown(touchDown)
    .onStart(() => {
      if (!ownsScroll.value && !dragging.value) {
        scheduleOnRN(activateItem, true);
      }
    });

  const visualLayer = (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={StyleSheet.absoluteFill}
    >
      {data.slice(range.start, range.end).map((item, offset) => (
        <GridCell
          key={item.profileHash}
          index={range.start + offset}
          layout={layers}
          item={item}
          renderItem={renderItem}
        />
      ))}
      {showOverlay &&
        data
          .slice(range.start, range.end)
          .map((item, offset) => (
            <GridCell
              overlay
              key={'overlay:' + item.profileHash}
              index={range.start + offset}
              layout={layers}
              item={item}
              renderItem={renderItem}
            />
          ))}
    </View>
  );
  return (
    <GestureDetector gesture={Gesture.Simultaneous(pinch, Gesture.Exclusive(hold, tap))}>
      <View
        style={styles.viewport}
        onLayout={(event) => {
          const { width, height } = event.nativeEvent.layout;
          if (width > 0 && height > 0) {
            viewport.value = { width, height, measured: true };
          }
        }}
      >
        <HistoryScrollView
          simultaneousHandlers={touchGestureRef}
          disallowInterruption={false}
          pinchGestureEnabled={false}
          ref={scroll}
          onScroll={onScroll}
          onContentSizeChange={(_, height) => {
            measuredHeight.value = height;
          }}
          scrollEventThrottle={16}
          refreshControl={
            mountRefreshControl ? (
              <HistoryRefreshControl
                simultaneousHandlers={touchGestureRef}
                animatedProps={refreshProps}
                enabled={canRefresh}
                refreshing={canRefresh && refreshing}
                onRefresh={onRefresh}
              />
            ) : undefined
          }
        >
          {count === 0 ? (
            <ListEmptyComponent />
          ) : (
            <Animated.View style={contentStyle}>
              <Animated.View
                pointerEvents="none"
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={[styles.visualLayer, viewportLayerStyle]}
              >
                <HistoryThumbnailFrame.Provider value={renderThumbnailFrame}>
                  {visualLayer}
                </HistoryThumbnailFrame.Provider>
              </Animated.View>
              <View style={StyleSheet.absoluteFill} pointerEvents="none">
                {data.slice(range.hitStart, range.hitEnd).map((item, offset) => (
                  <GridTarget
                    key={item.profileHash}
                    index={range.hitStart + offset}
                    visible={
                      range.hitStart + offset >= range.visibleStart &&
                      range.hitStart + offset < range.visibleEnd
                    }
                    layout={hitLayout}
                    item={item}
                    renderItem={renderItem}
                  />
                ))}
              </View>
            </Animated.View>
          )}
        </HistoryScrollView>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  viewport: { flex: 1, overflow: 'hidden' },
  visualLayer: { position: 'absolute', top: 0, left: 0, right: 0 },
  cell: { position: 'absolute' },
});
