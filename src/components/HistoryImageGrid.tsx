import React, {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  AppState,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Easing,
  cancelAnimation,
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
import { TabBarSafeArea } from '@/navigation/TabBarSafeArea';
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
import { useCategorySwipe, useImagePageGesture } from './HistoryCategoryPager';
import { useHistoryGridTouch } from './useHistoryGridTouch';

const AnimatedRefreshControl = Animated.createAnimatedComponent(RefreshControl);
const PINCH_SENSITIVITY = 0.65;
const SCALE_TOLERANCE = 0.015;

// 导航焦点在退后台时可能不变。只让网格订阅前后台变化，避免触发历史同步。
function subscribeToAppState(notify: () => void) {
  const subscription = AppState.addEventListener('change', notify);
  return () => subscription.remove();
}

const isAppActive = () => AppState.currentState === 'active';

export interface HistoryGridScrollRef {
  scrollToOffset: (options: { offset: number; animated?: boolean }) => void;
}

interface Props {
  initialColumns: number;
  playAnimations: boolean;
  onColumnsChange: (columns: number) => void;
  data: readonly HistoryItem[];
  onPressItem: (item: HistoryItem, animateFromTile: boolean) => void;
  onLongPressItem: (item: HistoryItem) => void;
  activeListRef?: React.RefObject<HistoryGridScrollRef | null>;
  renderItem: GridRenderer;
  contentInsetAdjustmentBehavior?: React.ComponentProps<
    typeof ScrollView
  >['contentInsetAdjustmentBehavior'];
  ListEmptyComponent: () => React.ReactNode;
  refreshing: boolean;
  onRefresh?: () => void;
}

type GridAnchor = ReturnType<typeof gridPinchAnchor> & {
  focusY: number;
  contentHeight: number;
  startDensity: number;
  startScale: number;
};

/** 双指移动时在 UI 线程计算每张图片的行、列与尺寸。只挂载视口及其前后的图片。 */
export function HistoryImageGrid({
  initialColumns,
  playAnimations,
  onColumnsChange,
  onPressItem,
  onLongPressItem,
  data,
  activeListRef,
  renderItem,
  ListEmptyComponent,
  contentInsetAdjustmentBehavior,
  refreshing,
  onRefresh,
}: Props) {
  const appActive = React.useSyncExternalStore(subscribeToAppState, isAppActive);
  const { width, height } = useWindowDimensions();
  const frame = useSharedValue({ width, height });
  const safeHeight = useSharedValue(height);
  const adjustForTabs = contentInsetAdjustmentBehavior === 'automatic';
  // 原生滚动范围包含底栏。捏合、吸附和滚动交接也要按底栏上方的可见高度计算。
  const viewport = useDerivedValue(() => ({
    width: frame.value.width,
    height: adjustForTabs ? Math.min(frame.value.height, safeHeight.value) : frame.value.height,
  }));
  const density = useSharedValue(initialColumns);
  const pinchActive = useSharedValue(false);
  const pivot = useSharedValue(0);
  const corrections = useSharedValue<number[]>([]);
  const correctionWeight = useSharedValue(0);
  const targetLogScale = useSharedValue(0);
  const snapColumns = useSharedValue(initialColumns);
  const logScale = useSharedValue(0);
  const measuredHeight = useSharedValue(0);
  const handoff = useSharedValue<{ target: number; from: number } | null>(null);
  const scrollY = useSharedValue(0);
  const alignedOffset = useSharedValue(0);
  // 松手时与图片层的位置在同一次属性更新中提交。
  const scrollProps = useAnimatedProps(() => ({ contentOffset: { x: 0, y: alignedOffset.value } }));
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
  const {
    columns: layers,
    active,
    revision,
    markReady,
    composition,
    selectLayer,
  } = useGridCrossfade(initialColumns);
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
  const [range, setRange] = useState({ hitStart: 0, hitEnd: 48, dominant: initialColumns });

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
      anchor.value?.focusY ?? 0,
      viewport.value.height,
      scrollY.value,
      count,
      handoff.value
    )
  );
  // 双指及吸附期间，焦点的位移只作用于图层与点击区域。
  const scrollCorrection = useDerivedValue(() =>
    anchor.value || handoff.value ? scrollY.value - viewportOffset.value : 0
  );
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
    height: frame.value.height,
    lead: preloadLead.value,
    correction: scrollCorrection.value,
  }));
  const hitShiftY = useDerivedValue(() => {
    const hit = gridLayerLayout(layerViewport.value, composition.value.dominant);
    return hit.shiftY + scrollCorrection.value;
  });
  const hitLayout = useDerivedValue<GridHitLayout>(() => ({
    columns: composition.value.dominant,
    size: layout.value.size,
    shiftY: hitShiftY.value,
  }));
  const contentStyle = useAnimatedStyle(() => {
    if (anchor.value) {
      // 两指按住时保持原生内容高度，避免 ScrollView 自动钳制滚动位置。
      return { height: anchor.value.contentHeight };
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
      ? anchoredOffset(grid, anchor.value, anchor.value.focusY, height, count)
      : viewportOffset.value;
    const target = Math.max(0, Math.min(grid.height - height, offset + delta));
    density.value = columns;
    anchor.value = null;
    if (target <= Math.max(0, measuredHeight.value - height)) {
      handoff.value = null;
      if (target !== scrollY.value) {
        alignedOffset.value = target;
        scrollY.value = target;
      }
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
      if (pinchActive.value || !anchor.value) {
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
      alignedOffset.value = destination;
      scrollY.value = destination;
    }
  );
  useAnimatedReaction(
    () => {
      const buffer = frame.value.height;
      const hit = hitLayout.value;
      const hitTop = scrollY.value - hit.shiftY;
      const firstHit = Math.max(0, Math.floor((hitTop - buffer) / hit.size) * hit.columns);
      const lastHit = Math.ceil((hitTop + 2 * buffer) / hit.size) * hit.columns;
      return {
        dominant: hit.columns,
        hitStart: Math.floor(firstHit / 24) * 24,
        hitEnd: Math.min(count, Math.ceil(lastHit / 24) * 24),
      };
    },
    (next, previous) => {
      const rangeChanged = next.hitStart !== previous?.hitStart || next.hitEnd !== previous?.hitEnd;
      if (rangeChanged || next.dominant !== previous?.dominant) {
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
  const categorySwipe = useCategorySwipe();
  const { touch, native, innerScroll, owned, consumeHold } = useHistoryGridTouch({
    pageGesture: categorySwipe?.pan,
    blockPageSwipe: categorySwipe?.block,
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
      cancelAnimation(density);
      pivot.value = hit.index;
      alignedOffset.value = scrollY.value;
      pinchActive.value = true;
      targetLogScale.value = 0;
      logScale.value = 0;
      const nextAnchor = {
        ...hit,
        focusY: focalY,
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
        const next = smoothPinchSample(
          logScale.value,
          targetLogScale.value,
          SCALE_TOLERANCE,
          elapsed
        );
        logScale.value = next;
        density.value = Math.max(
          MIN_GRID_COLUMNS,
          Math.min(MAX_GRID_COLUMNS, anchor.value.startDensity / Math.exp(next))
        );
        requestAnimationFrame(followInput);
      };
      requestAnimationFrame(followInput);
    },
    movePinch: (distance) => {
      'worklet';
      if (!pinchActive.value || !anchor.value) {
        return;
      }
      targetLogScale.value = trackOutsideBand(
        targetLogScale.value,
        PINCH_SENSITIVITY * Math.log(distance / anchor.value.startScale),
        SCALE_TOLERANCE
      );
    },
    endPinch: () => {
      'worklet';
      if (!pinchActive.value) {
        return;
      }
      pinchActive.value = false;
      const intended = anchor.value
        ? anchor.value.startDensity / Math.exp(targetLogScale.value)
        : density.value;
      const columns = Math.max(MIN_GRID_COLUMNS, Math.min(MAX_GRID_COLUMNS, Math.round(intended)));
      snapColumns.value = columns;
      if (columns !== lastSavedColumns.value) {
        lastSavedColumns.value = columns;
        scheduleOnRN(onColumnsChange, columns);
      }
      const timing = { duration: 200, easing: Easing.out(Easing.cubic) };
      density.value = withTiming(columns, timing, (finished) => {
        if (finished) {
          settleAndScroll(0);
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
  const canPressImage = categorySwipe?.canPressImage;
  const touchDown: NonNullable<ReturnType<typeof Gesture.Tap>['handlers']['onTouchesDown']> = (
    event,
    manager
  ) => {
    'worklet';
    if (event.allTouches.length !== 1 || owned.value || canPressImage?.() === false) {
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
      if (success && canPressImage?.() !== false) {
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
  const refreshControl = onRefresh ? (
    <AnimatedRefreshControl
      animatedProps={refreshProps}
      refreshing={refreshing}
      onRefresh={() => {
        if (!owned.value) {
          onRefresh();
        }
      }}
    />
  ) : undefined;
  // Android 的刷新控件包在外层，让位置属性和滚动事件都绑定到真正的 ScrollView。
  const scrollView = (
    <Animated.ScrollView
      contentInsetAdjustmentBehavior={contentInsetAdjustmentBehavior}
      pinchGestureEnabled={false}
      ref={attachScroll}
      animatedProps={scrollProps}
      onScroll={onScroll}
      onContentSizeChange={(_, height) => {
        measuredHeight.value = height;
      }}
      scrollEventThrottle={16}
      refreshControl={Platform.OS === 'android' ? undefined : refreshControl}
    >
      {count === 0 ? (
        <ListEmptyComponent />
      ) : (
        <Animated.View style={contentStyle}>
          <View
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={StyleSheet.absoluteFill}
          >
            {layers.map((columns) => (
              <HistoryGridLayer
                key={columns}
                columns={columns}
                composition={composition}
                revision={columns === active && layers.length > 1 ? revision : undefined}
                markReady={markReady}
                preloadEnabled={columns === active}
                playAnimations={appActive && playAnimations && columns === range.dominant}
                data={data}
                renderItem={renderItem}
                viewport={layerViewport}
                viewWindow={viewWindow}
                width={width}
              />
            ))}
          </View>
          <View
            style={StyleSheet.absoluteFill}
            pointerEvents={categorySwipe?.nativePaging ? 'box-none' : 'none'}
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
          </View>
        </Animated.View>
      )}
    </Animated.ScrollView>
  );
  return (
    <View
      style={styles.viewport}
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        if (width > 0 && height > 0) {
          frame.value = { width, height };
        }
      }}
    >
      {adjustForTabs && (
        <TabBarSafeArea
          style={StyleSheet.absoluteFill}
          onLayout={(event) => {
            const visibleHeight = event.nativeEvent.layout.height;
            if (visibleHeight > 0) {
              safeHeight.value = visibleHeight;
            }
          }}
        />
      )}
      <GestureDetector gesture={native}>
        {Platform.OS === 'android' && refreshControl
          ? React.cloneElement(
              refreshControl,
              { style: styles.scroll },
              <GestureDetector gesture={innerScroll}>{scrollView}</GestureDetector>
            )
          : scrollView}
      </GestureDetector>
    </View>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  viewport: { flex: 1, overflow: 'hidden' },
});
