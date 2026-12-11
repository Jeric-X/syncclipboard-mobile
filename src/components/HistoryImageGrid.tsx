import React, {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { RefreshControl, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Easing,
  cancelAnimation,
  scrollTo,
  setNativeProps,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
  useAnimatedProps,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { MIN_GRID_COLUMNS, MAX_GRID_COLUMNS } from '@/hooks/useHistoryDisplaySettings';
import type { HistoryItem } from '@/types/clipboard';
import {
  anchoredOffset,
  gridViewportOffset,
  type GridHitLayout,
  gridGeometry,
  gridPosition,
  gridPinchAnchor,
  gridAnchorPosition,
  smoothPinchSample,
  trackOutsideBand,
} from './historyGridMotion';
import {
  GridCell,
  HistoryGridLayer,
  type GridRenderer,
  useGridCrossfade,
  gridLayerLayout,
  gridCellAtPoint,
  gridLayerPinchAnchor,
} from './HistoryGridLayer';
import { useImagePageGesture } from './HistoryCategoryPager';
import { useHistoryGridTouch } from './useHistoryGridTouch';

const AnimatedRefreshControl = Animated.createAnimatedComponent(RefreshControl);
/** RN 将原生滚动视图作为刷新控件的子节点传入时，给它单独绑定手势。 */
function GridRefreshControl({
  scrollGesture,
  children,
  ...props
}: Omit<React.ComponentProps<typeof AnimatedRefreshControl>, 'children'> & {
  children?: React.ReactElement;
  scrollGesture: ReturnType<typeof Gesture.Native>;
}) {
  return (
    <AnimatedRefreshControl {...props}>
      {children ? <GestureDetector gesture={scrollGesture}>{children}</GestureDetector> : undefined}
    </AnimatedRefreshControl>
  );
}

const SCALE_TOLERANCE = 0.015;
const FOCUS_TOLERANCE = 2;

export interface HistoryGridScrollRef {
  scrollToOffset: (options: { offset: number; animated?: boolean }) => void;
}

interface Props {
  onSwipeDrag: (distance: number) => void;
  onSwipe: (direction: number) => void;
  initialColumns: number;
  onColumnsChange: (columns: number) => void;
  data: readonly HistoryItem[];
  onPressItem: (item: HistoryItem, animateFromTile: boolean) => void;
  onLongPressItem: (item: HistoryItem) => void;
  activeListRef?: React.RefObject<HistoryGridScrollRef | null>;
  renderItem: GridRenderer;
  ListEmptyComponent: () => React.ReactNode;
  refreshing: boolean;
  onRefresh?: () => void;
}

/** 目标暂不可达时才在内容坐标内补足位移，原生容器承载其余滚动。 */
export function gridScrollCorrection(
  actual: number,
  target: number,
  available: number,
  pending: boolean
) {
  'worklet';
  return pending || target > available + 1 ? actual - target : 0;
}

type GridAnchor = ReturnType<typeof gridPinchAnchor> & {
  contentHeight: number;
  startDensity: number;
  startScale: number;
};

/** 双指移动时在 UI 线程计算每张图片的行、列与尺寸。只挂载视口及其前后的图片。 */
export function HistoryImageGrid({
  initialColumns,
  onSwipeDrag,
  onSwipe,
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
  const viewport = useSharedValue({ width, height });
  const density = useSharedValue(initialColumns);
  const pinchActive = useSharedValue(false);
  const pivot = useSharedValue(0);
  const corrections = useSharedValue<number[]>([]);
  const correctionWeight = useSharedValue(0);
  const input = useSharedValue({ y: 0, logScale: 0 });
  const snapColumns = useSharedValue(initialColumns);
  const logScale = useSharedValue(0);
  const measuredHeight = useSharedValue(0);
  const snapPhase = useSharedValue<'idle' | 'animating' | 'aligning'>('idle');
  const handoff = useSharedValue<{ target: number; from: number } | null>(null);
  const scrollY = useSharedValue(0);
  const preloadLead = useSharedValue(height);
  const scrollComponent = useRef<ScrollView | null>(null);
  const scroll = useAnimatedRef<NonNullable<ReturnType<ScrollView['getNativeScrollRef']>>>();
  const attachScroll = useCallback(
    (node: ScrollView | null) => {
      scrollComponent.current = node;
      const host = node?.getNativeScrollRef();
      if (host) {
        scroll(host);
      }
    },
    [scroll]
  );
  const count = data.length;
  const anchor = useSharedValue<GridAnchor | null>(null);
  const focusY = useSharedValue(0);
  const { columns: layers, active, composition, selectLayer } = useGridCrossfade(initialColumns);
  const lastSavedColumns = useSharedValue(initialColumns);
  // 保持视口铺满，缩小时在刚露出下一列时开始计时过渡。
  useAnimatedReaction(
    () => Math.ceil(density.value),
    (columns, previous) => {
      if (columns !== previous) {
        scheduleOnRN(selectLayer, columns);
      }
    }
  );
  const [range, setRange] = useState({ hitStart: 0, hitEnd: 48 });

  useImperativeHandle(
    activeListRef,
    () => ({
      scrollToOffset: ({ offset, animated = false }) =>
        scrollComponent.current?.scrollTo({ y: offset, animated }),
    }),
    []
  );

  const layout = useDerivedValue(() => gridGeometry(viewport.value.width, density.value, count));
  // 捏合时按焦点准备可见区域，滚动命令发出后也无需等待事件才挂载目标行。
  const viewportOffset = useDerivedValue(() =>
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
  const scrollCorrection = useDerivedValue(() => {
    if (!anchor.value && !handoff.value) {
      return 0;
    }
    return gridScrollCorrection(
      scrollY.value,
      viewportOffset.value,
      Math.max(0, measuredHeight.value - viewport.value.height),
      handoff.value !== null
    );
  });
  const correctionStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: scrollCorrection.value }],
  }));
  const layerViewport = useDerivedValue(() => {
    const grid = layout.value;
    const index = Math.max(0, Math.min(pivot.value, count - 1));
    const position = anchor.value
      ? gridAnchorPosition(grid, index, anchor.value.start)
      : gridPosition(grid, index);
    return {
      width,
      offset: viewportOffset.value,
      pivot: index,
      pivotY: position.y,
      corrections: corrections.value,
      remaining: correctionWeight.value,
      size: grid.size,
    };
  });
  const viewWindow = useDerivedValue(() => ({
    offset: viewportOffset.value,
    height: viewport.value.height,
    lead: preloadLead.value,
  }));
  const hitLayout = useDerivedValue<GridHitLayout>(() =>
    gridLayerLayout(layerViewport.value, composition.value.dominant)
  );
  const contentStyle = useAnimatedStyle(() => {
    if (anchor.value) {
      const targetGrid = gridGeometry(viewport.value.width, snapColumns.value, count);
      // 只在焦点需要更多滚动空间时按整屏扩容，避免每个缩放样本重排原生内容。
      const page = Math.max(1, viewport.value.height);
      const required = (Math.ceil(viewportOffset.value / page) + 1) * page;
      return { height: Math.max(anchor.value.contentHeight, targetGrid.height, required) };
    }
    return { height: Math.max(layout.value.height, viewport.value.height) };
  });
  // 新的一指拖动可打断吸附，先换算到最终列数的坐标，再加上本次拖动距离。
  const settleAndScroll = (delta: number) => {
    'worklet';
    const columns = snapColumns.value;
    const grid = gridGeometry(viewport.value.width, columns, count);
    const height = viewport.value.height;
    const offset = anchor.value
      ? anchoredOffset(grid, anchor.value, input.value.y, height, count)
      : viewportOffset.value;
    const target = Math.max(0, Math.min(grid.height - height, offset + delta));
    snapPhase.value = 'idle';
    density.value = columns;
    focusY.value = input.value.y;
    anchor.value = null;
    if (target <= Math.max(0, measuredHeight.value - height)) {
      handoff.value = null;
      scrollTo(scroll, 0, target, false);
      scrollY.value = target;
    } else {
      handoff.value = { target, from: scrollY.value };
    }
  };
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
      if (pinchActive.value || snapPhase.value === 'idle' || !anchor.value) {
        return;
      }
      settleAndScroll(0);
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
    () => {
      if (!anchor.value) {
        return null;
      }
      return {
        offset: viewportOffset.value,
        actual: scrollY.value,
        available: Math.max(0, measuredHeight.value - viewport.value.height),
        finished: snapPhase.value === 'aligning' && focusY.value === input.value.y,
      };
    },
    (alignment) => {
      if (!alignment) {
        return;
      }
      const { offset, actual, available, finished } = alignment;
      // 内容增高前维持原生位置，测量完成后在 UI 线程接回锚点。
      if (offset > available + 1) {
        return;
      }
      if (Math.abs(actual - offset) > 1) {
        scrollTo(scroll, 0, Math.min(offset, available), false);
      } else if (finished) {
        snapPhase.value = 'idle';
        anchor.value = null;
      }
    }
  );

  useAnimatedReaction(
    () => {
      const buffer = viewport.value.height;
      const hit = hitLayout.value;
      const hitTop = viewportOffset.value - hit.shiftY;
      const firstHit = Math.max(0, Math.floor((hitTop - buffer) / hit.size) * hit.columns);
      const lastHit = Math.ceil((hitTop + 2 * buffer) / hit.size) * hit.columns;
      return {
        hitStart: Math.floor(firstHit / 24) * 24,
        hitEnd: Math.min(count, Math.ceil(lastHit / 24) * 24),
      };
    },
    (next, previous) => {
      if (next.hitStart !== previous?.hitStart || next.hitEnd !== previous?.hitEnd) {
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
  const pressed = useRef<HistoryItem | undefined>(undefined);
  const latest = useRef({ data, onLongPressItem, onPressItem });
  useLayoutEffect(() => {
    latest.current = { data, onLongPressItem, onPressItem };
  }, [data, onLongPressItem, onPressItem]);
  const rememberItem = (index: number) => {
    pressed.current = data[index];
  };
  const activateItem = useCallback(
    (longPress: boolean, animateFromTile = false, holdIndex?: number) => {
      const hash = pressed.current?.profileHash;
      pressed.current = undefined;
      const current = latest.current;
      if (holdIndex !== undefined && current.data[holdIndex]?.profileHash !== hash) {
        return;
      }
      const item = current.data.find((entry) => entry.profileHash === hash);
      if (item) {
        if (longPress) {
          current.onLongPressItem(item);
        } else {
          current.onPressItem(item, animateFromTile);
        }
      }
    },
    []
  );
  const cellUnderFinger = (x: number, y: number) => {
    'worklet';
    return gridCellAtPoint(
      layerViewport.value,
      composition.value,
      x,
      y + viewportOffset.value,
      count
    );
  };
  const pressedColumns = useSharedValue(0);
  const { touch, native, innerScroll, owned, consumeHold } = useHistoryGridTouch({
    onSwipeDrag,
    onSwipe,
    armRemainingHold: (x, y) => {
      'worklet';
      const { index } = cellUnderFinger(x, y);
      scheduleOnRN(rememberItem, index);
      return index;
    },
    remainingHold: (x, y, index) => {
      'worklet';
      if (index !== cellUnderFinger(x, y).index) {
        return false;
      }
      scheduleOnRN(activateItem, true, false, index);
      return true;
    },
    scrollBy: settleAndScroll,
    beginPinch: (x, focalY, distance) => {
      'worklet';
      if (count === 0) {
        return;
      }
      const previous = layerViewport.value;
      const hit = gridLayerPinchAnchor(previous, composition.value, x, focalY, count);
      handoff.value = null;
      snapPhase.value = 'idle';
      cancelAnimation(density);
      cancelAnimation(focusY);
      pivot.value = hit.index;
      pinchActive.value = true;
      focusY.value = focalY;
      input.value = { y: focalY, logScale: 0 };
      logScale.value = 0;
      const nextAnchor = {
        ...hit,
        start: { ...hit.start, lower: layout.value.lower, progress: layout.value.progress },
        contentHeight: Math.max(measuredHeight.value, viewport.value.height),
        startDensity: density.value,
        startScale: distance,
      };
      const grid = layout.value;
      const nextOffset = anchoredOffset(grid, nextAnchor, focalY, viewport.value.height, count);
      const nextY = gridAnchorPosition(grid, hit.index, nextAnchor.start).y - nextOffset;
      const offsets: number[] = [];
      // 在淡化途中换焦点时，每一层都从刚才的屏幕坐标继续移动。
      for (let col = MIN_GRID_COLUMNS; col <= MAX_GRID_COLUMNS; col++) {
        if (composition.value.alpha[col] > 0) {
          const layer = gridLayerLayout(previous, col);
          const rowTop = layer.shiftY + Math.floor(hit.index / col) * layer.size;
          offsets[col] = rowTop - previous.offset - nextY;
        }
      }
      anchor.value = nextAnchor;
      corrections.value = offsets;
      correctionWeight.value = 1;
      correctionWeight.value = withTiming(0, { duration: 160 });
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
    },
    movePinch: (focalY, distance) => {
      'worklet';
      if (!pinchActive.value || !anchor.value) {
        return;
      }
      const previous = input.value;
      input.value = {
        y: trackOutsideBand(previous.y, focalY, FOCUS_TOLERANCE),
        logScale: trackOutsideBand(
          previous.logScale,
          Math.log(distance / anchor.value.startScale),
          SCALE_TOLERANCE
        ),
      };
    },
    endPinch: () => {
      'worklet';
      if (!pinchActive.value) {
        return;
      }
      pinchActive.value = false;
      const intended = anchor.value
        ? anchor.value.startDensity / Math.exp(input.value.logScale)
        : density.value;
      const columns = Math.max(MIN_GRID_COLUMNS, Math.min(MAX_GRID_COLUMNS, Math.round(intended)));
      snapColumns.value = columns;
      snapPhase.value = 'animating';
      if (columns !== lastSavedColumns.value) {
        lastSavedColumns.value = columns;
        scheduleOnRN(onColumnsChange, columns);
      }
      const timing = { duration: 200, easing: Easing.out(Easing.cubic) };
      focusY.value = withTiming(input.value.y, timing);
      density.value = withTiming(columns, timing, (finished) => {
        if (finished) {
          snapPhase.value = 'aligning';
        }
      });
    },
  });
  const refreshProps = useAnimatedProps(() => ({ enabled: !owned.value }));
  useAnimatedReaction(
    () => owned.value,
    (locked, previous) => {
      if (previous !== null && locked !== previous) {
        setNativeProps(scroll, { scrollEnabled: !locked });
      }
    }
  );
  const touchDown: NonNullable<ReturnType<typeof Gesture.Tap>['handlers']['onTouchesDown']> = (
    event,
    manager
  ) => {
    'worklet';
    if (event.allTouches.length !== 1 || owned.value) {
      manager.fail();
      return;
    }
    const point = event.allTouches[0];
    const { index, columns } = cellUnderFinger(point.x, point.y);
    pressedColumns.value = columns;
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
      if (success) {
        scheduleOnRN(activateItem, false, pressedColumns.value === composition.value.dominant);
      }
    });
  const hold = Gesture.LongPress()
    .maxDistance(10)
    .onTouchesDown(touchDown)
    .onStart(() => {
      consumeHold();
      scheduleOnRN(activateItem, true);
    });

  useImagePageGesture(Gesture.Simultaneous(touch, Gesture.Exclusive(hold, tap)));
  return (
    <View
      style={styles.viewport}
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        if (width > 0 && height > 0) {
          viewport.value = { width, height };
        }
      }}
    >
      <GestureDetector gesture={native}>
        <Animated.ScrollView
          pinchGestureEnabled={false}
          ref={attachScroll}
          onScroll={onScroll}
          onContentSizeChange={(_, height) => {
            measuredHeight.value = height;
          }}
          scrollEventThrottle={16}
          refreshControl={
            onRefresh ? (
              <GridRefreshControl
                scrollGesture={innerScroll}
                animatedProps={refreshProps}
                refreshing={refreshing}
                onRefresh={() => {
                  if (!owned.value) {
                    onRefresh();
                  }
                }}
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
                style={[StyleSheet.absoluteFill, correctionStyle]}
              >
                {layers.map((columns) => (
                  <HistoryGridLayer
                    key={columns}
                    columns={columns}
                    composition={composition}
                    preloadEnabled={columns === active}
                    data={data}
                    renderItem={renderItem}
                    viewport={layerViewport}
                    viewWindow={viewWindow}
                    width={width}
                  />
                ))}
              </Animated.View>
              <Animated.View
                style={[StyleSheet.absoluteFill, correctionStyle]}
                pointerEvents="none"
              >
                {data.slice(range.hitStart, range.hitEnd).map((item, offset) => (
                  <GridCell
                    key={item.profileHash}
                    index={range.hitStart + offset}
                    layout={hitLayout}
                    item={item}
                    renderItem={renderItem}
                  />
                ))}
              </Animated.View>
            </Animated.View>
          )}
        </Animated.ScrollView>
      </GestureDetector>
    </View>
  );
}

const styles = StyleSheet.create({
  viewport: { flex: 1, overflow: 'hidden' },
});
