import { compareHash } from '@/utils/clipboard/profileId';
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
  type ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import {
  GestureStateManager,
  InterceptingGestureDetector,
  VirtualGestureDetector,
  useExclusiveGestures,
  useLongPressGesture,
  useSimultaneousGestures,
  useTapGesture,
  type GestureTouchEvent,
} from 'react-native-gesture-handler';
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
  useAnimatedProps,
} from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';
import { MIN_GRID_COLUMNS, MAX_GRID_COLUMNS } from '@/hooks/useHistoryDisplaySettings';
import { TabBarSafeArea } from '@/navigation/TabBarSafeArea';
import type { HistoryItem } from '@/types/clipboard';
import {
  anchoredOffset,
  gridViewportOffset,
  type GridHitLayout,
  gridColumnState,
  gridGeometry,
  gridAnchorY,
  smoothPinchSample,
  trackOutsideBand,
} from './historyGridMotion';
import {
  GridCell,
  HistoryGridLayer,
  type GridRenderer,
  type GridLayerViewport,
  gridLayerLayout,
  gridCellAtPoint,
  gridLayerPinchAnchor,
} from './HistoryGridLayer';
import { useCategorySwipe, useImagePageGesture } from './HistoryCategoryPager';
import { GridHitThumbnails } from './HistoryImageTile';
import type { PreviewOffset } from './historyImagePreviewSource';
import { GridThumbnails } from './historyGridThumbnails';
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
  previewOffset: PreviewOffset;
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

type GridAnchor = ReturnType<typeof gridLayerPinchAnchor> & {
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
  const correctionColumn = useSharedValue(initialColumns);
  const correction = useSharedValue(0);
  const targetLogScale = useSharedValue(0);
  const snapColumns = useSharedValue(initialColumns);
  const logScale = useSharedValue(0);
  const measuredHeight = useSharedValue(0);
  const handoff = useSharedValue<{ target: number; from: number } | null>(null);
  const scrollY = useSharedValue(0);
  const alignedOffset = useSharedValue(0);
  // 原生位置负责滚动、读屏和预览测量。图片独立使用逻辑视口，避免跨帧交接闪白。
  const offsetProps = useAnimatedProps(() => ({ contentOffset: { x: 0, y: alignedOffset.value } }));
  const preloadLead = useSharedValue(height);
  const scroll = useAnimatedRef<ScrollViewInstance>();
  const count = data.length;
  const anchor = useSharedValue<GridAnchor | null>(null);
  const lastSavedColumns = useSharedValue(initialColumns);
  const nativeSize = useSharedValue(width / initialColumns);
  const [thumbnails] = useState(() => new GridThumbnails());
  const [range, setRange] = useState({ hitStart: 0, hitEnd: 48 });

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
  // 捏合与吸附期间按锚点换列，滚动量无法代表单张图片的位移。
  const previewOffset = useDerivedValue(() => (anchor.value ? null : viewportOffset.value));
  useImperativeHandle(
    activeListRef,
    () => ({
      previewOffset,
      scrollToOffset: ({ offset, animated = false }) =>
        scroll.current?.scrollTo({ y: offset, animated }),
    }),
    [scroll, previewOffset]
  );
  const displayed = useSharedValue({
    columns: initialColumns,
    confirmed: initialColumns,
    since: 0,
  });
  const trailingPivot = useSharedValue(0);
  // 一指拖动会立刻清除手势锚点。旧格子提交前仍按起手时的残列定位。
  const edgeColumns = useSharedValue<number | undefined>(undefined);
  const layerViewport = useDerivedValue<GridLayerViewport>(() => {
    const grid = layout.value;
    const index = Math.max(0, Math.min(pivot.value, count - 1));
    const { columns, confirmed } = displayed.value;
    // 捏合点位于残列时，收回这一列的过程也要连续消化它和主网格之间的行差。
    const edgeStart = anchor.value?.anchorOnEdge ? anchor.value.start : null;
    const onSameEdge = edgeStart && edgeStart.lower === grid.lower && edgeStart.progress > 0;
    return {
      columns,
      trailing: grid.upper > columns,
      deferSwap: columns !== confirmed,
      nativeSize: nativeSize.value,
      offset: viewportOffset.value,
      pivot: index,
      trailingPivot: trailingPivot.value,
      edgeColumns: edgeColumns.value,
      edgeWeight: onSameEdge ? Math.min(1, grid.progress / edgeStart.progress) : 0,
      pivotY: gridAnchorY(grid, index, anchor.value?.start),
      correction: columns === correctionColumn.value ? correction.value : 0,
      size: grid.size,
    };
  });
  // 手势直接按 layerViewport 命中图片。捏合期间无需逐帧移动读屏和预览测量节点。
  const hitLayout = useSharedValue<GridHitLayout>({
    columns: initialColumns,
    size: width / initialColumns,
    shiftY: 0,
  });
  useAnimatedReaction(
    () => {
      if (anchor.value) {
        return null;
      }
      const hit = gridLayerLayout(layerViewport.value);
      const pendingOffset = handoff.value ? scrollY.value - viewportOffset.value : 0;
      return { ...hit, shiftY: hit.shiftY + pendingOffset };
    },
    (next, previous) => {
      if (!next) {
        return;
      }
      if (
        next.columns !== previous?.columns ||
        next.size !== previous.size ||
        next.shiftY !== previous.shiftY
      ) {
        hitLayout.value = next;
      }
    }
  );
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
    if (target <= Math.max(0, measuredHeight.value - height) + 1) {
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
  // 内容增高后补交原生偏移。等待期间单指滚动的位移也要计入。
  const contentMeasured = (measured: number) => {
    'worklet';
    measuredHeight.value = measured;
    const pending = handoff.value;
    if (!pending) {
      return;
    }
    const viewportHeight = viewport.value.height;
    const maxOffset = Math.max(0, layout.value.height - viewportHeight);
    const target = Math.min(maxOffset, pending.target);
    if (target > Math.max(0, measured - viewportHeight) + 1) {
      return;
    }
    const offset = target + scrollY.value - pending.from;
    const destination = Math.max(0, Math.min(maxOffset, offset));
    handoff.value = null;
    alignedOffset.value = destination;
    scrollY.value = destination;
  };
  useAnimatedReaction(
    () => {
      const buffer = frame.value.height;
      const hit = hitLayout.value;
      const hitTop = scrollY.value - hit.shiftY;
      const firstHit = Math.max(0, Math.floor((hitTop - buffer) / hit.size) * hit.columns);
      const lastHit = Math.ceil((hitTop + 2 * buffer) / hit.size) * hit.columns;
      return {
        hitStart: Math.floor(firstHit / 24) * 24,
        hitEnd: Math.min(count, Math.ceil(lastHit / 24) * 24),
      };
    },
    (next, previous) => {
      const rangeChanged = next.hitStart !== previous?.hitStart || next.hitEnd !== previous?.hitEnd;
      if (rangeChanged) {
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
    const item = data[index];
    pressed.current = thumbnails.canPress(item?.fileUri) ? item : undefined;
  };
  const activateItem = useCallback(
    (longPress: boolean, animateFromTile = false, holdIndex?: number) => {
      const hash = pressed.current?.profileHash;
      pressed.current = undefined;
      const current = latest.current;
      if (holdIndex !== undefined && !compareHash(current.data[holdIndex]?.profileHash, hash)) {
        return;
      }
      const item = current.data.find((entry) => compareHash(entry.profileHash, hash));
      if (item && thumbnails.canPress(item.fileUri)) {
        if (longPress) {
          current.onLongPressItem(item);
        } else {
          current.onPressItem(item, animateFromTile);
        }
      }
    },
    [thumbnails]
  );
  const cellUnderFinger = (x: number, y: number) => {
    'worklet';
    return gridCellAtPoint(layerViewport.value, x, y + viewportOffset.value, count);
  };
  const pressedColumns = useSharedValue(0);
  const categorySwipe = useCategorySwipe();
  const { touch, native, refresh, scrollEnabled, consumeHold } = useHistoryGridTouch({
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
      const hit = gridLayerPinchAnchor(previous, x, focalY, count);
      handoff.value = null;
      cancelAnimation(density);
      pivot.value = hit.index;
      // 在右侧残列上重新捏合时，保留它与主布局之间原有的行号差。
      if (!previous.trailing) {
        trailingPivot.value = hit.index;
      }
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
      const nextY = gridAnchorY(grid, hit.index, nextAnchor.start) - nextOffset;
      edgeColumns.value = hit.anchorOnEdge ? nextAnchor.start.lower : undefined;
      anchor.value = nextAnchor;
      correctionColumn.value = previous.columns;
      correction.value = hit.start.y - previous.offset - nextY;
      correction.value = withTiming(0, { duration: 160 });
      const generation = ++pinchGeneration.value;
      let lastFrame = performance.now();
      const followInput = () => {
        if (!pinchActive.value || !anchor.value || generation !== pinchGeneration.value) {
          return;
        }
        const now = performance.now();
        const elapsed = now - lastFrame;
        lastFrame = now;
        // 一次采样跳过整列时直接跟上最新输入，不让平滑插值补播中途布局。
        const target = anchor.value.startDensity / Math.exp(targetLogScale.value);
        const skipped = Math.abs(target - density.value) >= 1;
        const next = skipped
          ? targetLogScale.value
          : smoothPinchSample(logScale.value, targetLogScale.value, SCALE_TOLERANCE, elapsed);
        logScale.value = next;
        const nextDensity = Math.max(
          MIN_GRID_COLUMNS,
          Math.min(MAX_GRID_COLUMNS, anchor.value.startDensity / Math.exp(next))
        );
        // 复用跟手帧计时，静止时也能确认换列，跳列和反向不会留下旧定时器。
        const current = displayed.value;
        const state = gridColumnState(current, density.value, nextDensity, now);
        if (state.columns !== current.columns) {
          trailingPivot.value = pivot.value;
        }
        if (state !== current) {
          displayed.value = state;
        }
        density.value = nextDensity;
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
      // 松手直接采用最终列数，吸附动画不再经过中间换图点。
      if (columns !== displayed.value.columns) {
        trailingPivot.value = pivot.value;
      }
      displayed.value = { columns, confirmed: columns, since: 0 };
      snapColumns.value = columns;
      if (columns !== lastSavedColumns.value) {
        lastSavedColumns.value = columns;
        scheduleOnRN(onColumnsChange, columns);
      }
      // 快速松手时最后一次移动可能还未到达下一帧。
      if (Math.abs(columns - density.value) > 1) {
        density.value = columns;
      }
      const timing = { duration: 200, easing: Easing.out(Easing.cubic) };
      density.value = withTiming(columns, timing, (finished) => {
        if (finished) {
          settleAndScroll(0);
        }
      });
    },
  });
  // 捏合结束后可能还留有一指，或者仍在吸附。两者都结束才更新解码尺寸。
  const frozen = useDerivedValue(() => anchor.value !== null || !scrollEnabled.value);
  useAnimatedReaction(
    () => (frozen.value ? 0 : viewport.value.width / snapColumns.value),
    (size) => {
      if (size > 0) {
        nativeSize.value = size;
      }
    }
  );
  const viewWindow = useDerivedValue(() => ({
    width: viewport.value.width,
    offset: viewportOffset.value,
    height: frame.value.height,
    lead: preloadLead.value,
    pinching: anchor.value !== null,
    frozen: frozen.value || nativeSize.value !== viewport.value.width / snapColumns.value,
  }));
  // iOS 停用原生手势不会停掉 UIScrollView。单独更新滚动开关，避免重发上次的定位偏移。
  const scrollProps = useAnimatedProps(() => ({ scrollEnabled: scrollEnabled.value }));
  const refreshProps = useAnimatedProps(() => ({ enabled: scrollEnabled.value }));
  const canPressImage = categorySwipe?.canPressImage;
  const touchDown = (event: GestureTouchEvent) => {
    'worklet';
    if (event.allTouches.length !== 1 || !scrollEnabled.value || canPressImage?.() === false) {
      GestureStateManager.fail(event.handlerTag);
      return;
    }
    const point = event.allTouches[0];
    const { index, columns } = cellUnderFinger(point.x, point.y);
    pressedColumns.value = columns;
    if (index < 0) {
      GestureStateManager.fail(event.handlerTag);
      return;
    }
    scheduleOnRN(rememberItem, index);
  };
  const hold = useLongPressGesture({
    maxDistance: 10,
    onTouchesDown: touchDown,
    onActivate: () => {
      consumeHold();
      scheduleOnRN(activateItem, true);
    },
  });
  const tap = useTapGesture({
    maxDistance: 10,
    onTouchesDown: touchDown,
    onDeactivate: (event) => {
      if (!event.canceled && canPressImage?.() !== false) {
        const aligned = !anchor.value && pressedColumns.value === layerViewport.value.columns;
        scheduleOnRN(activateItem, false, aligned);
      }
    },
  });
  const press = useExclusiveGestures(hold, tap);
  useImagePageGesture(useSimultaneousGestures(touch, press));
  const refreshControl = onRefresh ? (
    <AnimatedRefreshControl
      animatedProps={refreshProps}
      refreshing={refreshing}
      onRefresh={() => {
        if (scrollEnabled.value) {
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
      ref={scroll}
      animatedProps={[offsetProps, scrollProps]}
      onScroll={onScroll}
      onContentSizeChange={(_, height) => {
        scheduleOnUI(contentMeasured, height);
      }}
      scrollEventThrottle={16}
      refreshControl={Platform.OS === 'android' ? undefined : refreshControl}
    >
      {count === 0 ? (
        <ListEmptyComponent />
      ) : (
        <Animated.View style={[styles.grid, contentStyle]}>
          <View
            style={StyleSheet.absoluteFill}
            pointerEvents={categorySwipe?.nativePaging ? 'box-none' : 'none'}
          >
            <GridHitThumbnails.Provider value={thumbnails}>
              {data.slice(range.hitStart, range.hitEnd).map((item, offset) => (
                <GridCell
                  key={item.profileHash}
                  index={range.hitStart + offset}
                  layout={hitLayout}
                  item={item}
                  renderItem={renderItem}
                />
              ))}
            </GridHitThumbnails.Provider>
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
      {/* 保留一份图片视图。原生滚动位置和变换可能分帧生效，绘制不随原生内容一起跳转。 */}
      {count > 0 && (
        <View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[StyleSheet.absoluteFill, styles.grid]}
        >
          <HistoryGridLayer
            thumbnails={thumbnails}
            refreshing={refreshing}
            playAnimations={appActive && playAnimations}
            data={data}
            renderItem={renderItem}
            viewport={layerViewport}
            viewWindow={viewWindow}
          />
        </View>
      )}
      <InterceptingGestureDetector gesture={native}>
        {Platform.OS === 'android' && refreshControl ? (
          <VirtualGestureDetector gesture={refresh}>
            {React.cloneElement(refreshControl, { style: styles.scroll }, scrollView)}
          </VirtualGestureDetector>
        ) : (
          scrollView
        )}
      </InterceptingGestureDetector>
    </View>
  );
}

const styles = StyleSheet.create({
  // 触点是从物理左边缘量起的。绘制与预览测量共用这个原点。
  grid: { direction: 'ltr' },
  scroll: { flex: 1 },
  viewport: { flex: 1, overflow: 'hidden' },
});
