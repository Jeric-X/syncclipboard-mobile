import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  I18nManager,
  useWindowDimensions,
  Platform,
  Text,
  Pressable,
  Keyboard,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  View,
} from 'react-native';
import {
  GestureDetector,
  State,
  GestureStateManager,
  usePanGesture,
  type PanGestureConfig,
} from 'react-native-gesture-handler';
import Reanimated, {
  cancelAnimation,
  Easing,
  useDerivedValue,
  type SharedValue,
  scrollTo,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedStyle,
  useScrollOffset,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';
import type { Route } from 'react-native-tab-view';
import { useTheme } from '@/hooks/useTheme';

function historyDragAxis(dx: number, dy: number): 'none' | 'vertical' | 'horizontal' {
  'worklet';
  const x = Math.abs(dx);
  const y = Math.abs(dy);
  if (x > 10 && x > y * 1.25) {
    return 'horizontal';
  }
  return y > 10 ? 'vertical' : 'none';
}

const dismissKeyboard = () => Keyboard.dismiss();

interface Scene {
  active: boolean;
  route: Route & { imageOnly?: boolean };
}

const SceneContent = React.memo(function SceneContent({
  route,
  active,
  renderScene,
}: Scene & {
  renderScene: (scene: Scene) => React.ReactNode;
}) {
  return renderScene({ route, active });
});

function CategoryTab({
  route,
  selected,
  index,
  position,
  onPress,
}: {
  route: Route;
  selected: boolean;
  index: number;
  position: SharedValue<number>;
  onPress: () => void;
}) {
  const { theme } = useTheme();
  const { textSecondary, primary } = theme.colors;
  const selectedLabelStyle = useAnimatedStyle(() => ({
    opacity: Math.max(0, 1 - Math.abs(position.value - index)),
  }));
  return (
    <Pressable
      role="tab"
      accessibilityLabel={route.title}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={styles.tab}
    >
      <View pointerEvents="none">
        <Text style={[styles.label, { color: textSecondary }]}>{route.title}</Text>
        <Reanimated.Text
          style={[styles.label, styles.selectedLabel, { color: primary }, selectedLabelStyle]}
        >
          {route.title}
        </Reanimated.Text>
      </View>
    </Pressable>
  );
}

/** 指示器与分页共用连续位置。松手且页面停稳后再开始计时。 */
function CategoryIndicator({
  routes,
  current,
  position,
  moving,
  width,
}: {
  routes: Route[];
  current: number;
  position: SharedValue<number>;
  moving: SharedValue<boolean>;
  width: number;
}) {
  const {
    theme: { colors: c },
  } = useTheme();
  const opacity = useSharedValue(0);
  const { fontScale } = useWindowDimensions();
  const available = Math.max(1, Math.min(width - 48, 390));
  // 只测量可能进入窗口的名称，快滑时两侧各多备两项。重名分类只共享文字宽度。
  const minimum = Math.min(available, 40 * fontScale);
  const radius = Math.ceil(available / minimum) + 2;
  const first = Math.max(0, current - radius);
  const labels = routes.slice(first, current + radius + 1);
  const titles = new Set(labels.map((route) => route.title));
  const [measured, setMeasured] = useState(new Map<string | undefined, number>());
  const { slots, total } = useMemo(() => {
    const widths = routes.map(({ title }) => Math.max(minimum, measured.get(title) ?? minimum));
    // 优先完整显示。总宽度超限时仅截短超长名称，剩余空间均分给各项。
    const natural = widths.reduce((sum, value) => sum + value, 0);
    const limit = natural > available ? Math.min(available, 116 * fontScale) : available;
    const needed = widths.reduce((sum, value) => sum + Math.min(value, limit), 0);
    const extra = Math.max(0, available - needed) / widths.length;
    let start = 0;
    const slots = widths.map((value) => {
      const width = Math.min(value, limit) + extra;
      const slot = { start, width };
      start += width;
      return slot;
    });
    return { slots, total: Math.max(available, needed) };
  }, [available, fontScale, measured, minimum, routes]);
  const overflow = total - available;
  const activeSlot = useDerivedValue(() => {
    const page = Math.max(0, Math.min(slots.length - 1, position.value));
    const index = Math.floor(page);
    const from = slots[index];
    const to = slots[index + 1] ?? from;
    const progress = page - index;
    return {
      start: from.start + (to.start - from.start) * progress,
      width: from.width + (to.width - from.width) * progress,
    };
  });
  const shift = useDerivedValue(() => {
    const { start, width } = activeSlot.value;
    return Math.max(0, Math.min(overflow, start + (width - available) / 2));
  });
  const direction = I18nManager.isRTL ? -1 : 1;
  useAnimatedReaction(
    () => ({ active: moving.value, index: Math.round(position.value) }),
    (current, previous) => {
      if (!previous) {
        return;
      }
      if (current.active === previous.active && current.index === previous.index) {
        return;
      }
      cancelAnimation(opacity);
      opacity.value = 1;
      if (!current.active) {
        opacity.value = withDelay(500, withTiming(0, { duration: 130 }));
      }
    }
  );
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }));
  const track = useAnimatedStyle(() => ({
    transform: [{ translateX: -direction * shift.value }],
  }));
  const highlight = useAnimatedStyle(() => ({
    width: activeSlot.value.width,
    transform: [{ translateX: direction * activeSlot.value.start }],
  }));
  return (
    <Reanimated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.floating,
        { backgroundColor: c.surface + 'EE', borderColor: c.border + '99' },
        fade,
      ]}
    >
      <View style={[styles.window, { width: available }]}>
        {Array.from(titles, (title) => (
          <Text
            key={title}
            numberOfLines={1}
            style={[styles.floatingLabel, styles.measure, { paddingHorizontal: 8 * fontScale }]}
            onLayout={({ nativeEvent: { layout } }) => {
              setMeasured((previous) => {
                if (previous.get(title) === layout.width) {
                  return previous;
                }
                return new Map(previous).set(title, layout.width);
              });
            }}
          >
            {title}
          </Text>
        ))}
        <Reanimated.View style={[styles.track, { width: total }, track]}>
          <Reanimated.View
            style={[styles.highlight, { backgroundColor: c.localActionFill }, highlight]}
          />
          <View style={{ width: slots[first]?.start ?? 0 }} />
          {labels.map((route, i) => (
            <FloatingLabel
              key={route.key}
              title={route.title}
              start={slots[first + i].start}
              width={slots[first + i].width}
              index={first + i}
              position={position}
              shift={shift}
              available={available}
              overflow={overflow}
            />
          ))}
        </Reanimated.View>
      </View>
    </Reanimated.View>
  );
}

function FloatingLabel({
  title,
  index,
  start,
  width,
  position,
  shift,
  available,
  overflow,
}: {
  shift: SharedValue<number>;
  available: number;
  overflow: number;
  title?: string;
  index: number;
  start: number;
  width: number;
  position: SharedValue<number>;
}) {
  const {
    theme: { colors: c },
  } = useTheme();
  const edge = useAnimatedStyle(() => {
    const center = start + width / 2 - shift.value;
    const left = center + Math.max(0, width / 2 - shift.value);
    const right = available - center + Math.max(0, width / 2 - (overflow - shift.value));
    const visibility = Math.max(0, Math.min(1, Math.min(left, right) / width));
    return { opacity: Math.max(visibility, 1 - Math.abs(position.value - index)) };
  });
  const selected = useAnimatedStyle(() => ({
    opacity: Math.max(0, 1 - Math.abs(position.value - index)),
  }));
  return (
    <Reanimated.View style={[{ width }, edge]}>
      <Text numberOfLines={1} style={[styles.floatingLabel, { color: c.recordInk }]}>
        {title}
      </Text>
      <Reanimated.Text
        numberOfLines={1}
        style={[styles.floatingLabel, styles.selectedLabel, { color: c.localActionText }, selected]}
      >
        {title}
      </Reanimated.Text>
    </Reanimated.View>
  );
}

interface Props {
  allowPressRef?: React.Ref<() => boolean>;
  selectPageRef?: React.Ref<(index: number) => void>;
  navigationState: { index: number; routes: (Route & { custom?: boolean; imageOnly?: boolean })[] };
  initialWidth: number;
  nativePaging: boolean;
  imageGrid?: boolean;
  onIndexChange: (index: number) => void;
  onSwipePastEdge?: (edge: 'start' | 'end') => void;
  renderScene: (scene: Scene) => React.ReactNode;
}

/** 分类、横条和页面共用同一个位置；读屏开启时使用原生分页。 */
export function HistoryCategoryPager({
  navigationState,
  selectPageRef,
  allowPressRef,
  initialWidth,
  nativePaging,
  imageGrid,
  onIndexChange,
  onSwipePastEdge,
  renderScene,
}: Props) {
  const { theme } = useTheme();
  const { routes, index } = navigationState;
  const rtl = I18nManager.isRTL;
  const last = routes.length - 1;
  const physicalIndex = (logical: number) => (rtl ? last - logical : logical);
  const [width, setWidth] = useState(initialWidth);
  // 内置页保留浏览位置。标签分类数量没有上限，只挂载当前页、滑动目标及其相邻页。
  const [visited, setVisited] = useState(() => new Set<string>());
  const builtin = routes[index].custom ? undefined : routes[index].key;
  useEffect(() => {
    if (builtin) {
      setVisited((previous) => (previous.has(builtin) ? previous : new Set(previous).add(builtin)));
    }
  }, [builtin]);
  const native = useAnimatedRef<ScrollViewInstance>();
  const physical = physicalIndex(index);
  // 所有触摸分类共用同一个目标页。即使 React 还在渲染上一页，连续滑动也从最新目标接续。
  const page = useSharedValue(physical);
  const animatedX = useSharedValue(-1);
  const nativeOffset = useScrollOffset(nativePaging ? native : null);
  const tabCount = routes.length;
  // 横条与分页在同一 UI 帧上取位移，提交选中分类时不重建动画。
  const offset = useDerivedValue(() => {
    if (nativePaging) {
      return Math.max(0, Math.min(last * width, nativeOffset.value));
    }
    return animatedX.value >= 0 ? animatedX.value : page.value * width;
  });
  const position = useDerivedValue(() => {
    const physicalPage = width > 0 ? offset.value / width : page.value;
    return rtl ? last - physicalPage : physicalPage;
  });
  const indicatorStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: ((rtl ? -1 : 1) * position.value * width) / tabCount }],
  }));
  const stripStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: nativePaging ? 0 : -offset.value }],
  }));
  const nativeDragging = useSharedValue(false);
  const indicating = useDerivedValue(() => nativeDragging.value || animatedX.value >= 0);
  // 自定义图片网格只在切页期间预加载相邻页，停稳后释放离屏网格。
  const [passing, setPassing] = useState<number | null>(null);
  useAnimatedReaction(
    () => (indicating.value ? Math.round(position.value) : null),
    (next, previous) => {
      if (next !== previous) {
        scheduleOnRN(setPassing, next);
      }
    }
  );
  const generation = useSharedValue(0);
  const dragOrigin = useSharedValue<number | null>(null);
  const finger = useSharedValue<{ x: number; y: number } | null>(null);
  const blocked = useSharedValue(false);
  const axis = useSharedValue<ReturnType<typeof historyDragAxis>>('none');
  const [movingTo, setMovingTo] = useState<number | null>(null);
  const moving = movingTo !== null;
  useAnimatedReaction(
    () => (nativePaging ? animatedX.value : -1),
    (x) => {
      if (x >= 0) {
        scrollTo(native, x, 0, false);
      }
    }
  );
  const { settle, panConfig } = useMemo(() => {
    const prepare = (id: number, logical: number) => {
      if (generation.value !== id) {
        return;
      }
      setMovingTo(logical);
    };
    const commit = (id: number, logical: number) => {
      if (generation.value !== id) {
        return;
      }
      onIndexChange(logical);
      setMovingTo(null);
    };
    const settle = (destination: number, animate: boolean, releasedAt?: number) => {
      'worklet';
      const next = Math.max(0, Math.min(last, destination));
      const logical = rtl ? last - next : next;
      const target = next * width;
      const start = releasedAt ?? (animatedX.value >= 0 ? animatedX.value : page.value * width);
      const id = ++generation.value;
      page.value = next;
      dragOrigin.value = null;
      cancelAnimation(animatedX);
      const finish = () => {
        if (nativePaging) {
          scrollTo(native, target, 0, false);
        }
        animatedX.value = -1;
        scheduleOnRN(commit, id, logical);
      };
      if (!animate || Math.abs(start - target) <= 1) {
        finish();
        return;
      }
      scheduleOnRN(prepare, id, logical);
      animatedX.value = start;
      animatedX.value = withTiming(
        target,
        { duration: 230, easing: Easing.out(Easing.quad) },
        (finished) => {
          if (finished && generation.value === id) {
            finish();
          }
        }
      );
    };
    const block = () => {
      'worklet';
      blocked.value = true;
      if (dragOrigin.value !== null) {
        settle(page.value, false);
      }
    };
    // 缓存配置以保持手势引用稳定，避免无关更新通过上下文刷新图片网格。
    const panConfig: PanGestureConfig = {
      enabled: !nativePaging,
      manualActivation: true,
      onTouchesDown: (e) => {
        'worklet';
        if (e.allTouches.length !== 1) {
          block();
          finger.value = null;
          return;
        }
        const p = e.allTouches[0];
        finger.value = { x: p.absoluteX, y: p.absoluteY };
        blocked.value = false;
        axis.value = 'none';
      },
      onTouchesMove: (event) => {
        'worklet';
        if (
          event.allTouches.length !== 1 ||
          blocked.value ||
          !finger.value ||
          axis.value !== 'none'
        ) {
          return;
        }
        const point = event.allTouches[0];
        axis.value = historyDragAxis(
          point.absoluteX - finger.value.x,
          point.absoluteY - finger.value.y
        );
        if (axis.value === 'horizontal' && event.state !== State.ACTIVE) {
          GestureStateManager.activate(event.handlerTag);
        } else if (axis.value === 'vertical') {
          GestureStateManager.fail(event.handlerTag);
        }
      },
      onTouchesUp: (e) => {
        'worklet';
        if (finger.value !== null) {
          return;
        }
        const remaining = e.allTouches.filter(
          (p) => !e.changedTouches.some((up) => up.id === p.id)
        );
        if (remaining.length === 1) {
          const p = remaining[0];
          finger.value = { x: p.absoluteX, y: p.absoluteY };
          blocked.value = false;
          axis.value = 'none';
        }
      },
      onUpdate: (e) => {
        'worklet';
        if (blocked.value || !finger.value || e.numberOfPointers !== 1) {
          return;
        }
        const dx = e.absoluteX - finger.value.x;
        if (axis.value === 'none') {
          axis.value = historyDragAxis(dx, e.absoluteY - finger.value.y);
        }
        if (axis.value !== 'horizontal') {
          return;
        }
        if (dragOrigin.value === null) {
          ++generation.value;
          dragOrigin.value = animatedX.value >= 0 ? animatedX.value : page.value * width;
          cancelAnimation(animatedX);
        }
        animatedX.value = Math.max(0, Math.min(last * width, dragOrigin.value - dx));
      },
      onDeactivate: (e) => {
        'worklet';
        if (e.canceled || blocked.value || !finger.value || axis.value !== 'horizontal') {
          return;
        }
        const dx = e.absoluteX - finger.value.x;
        const step = Math.abs(dx) >= 40 ? -Math.sign(dx) : 0;
        // 连续滑动按 UI 线程的目标页判定首尾，React 选中项可能还没更新。
        const destination = page.value + step;
        settle(destination, true);
        if (step !== 0) {
          scheduleOnRN(dismissKeyboard);
          const logical = rtl ? last - destination : destination;
          const pastEdge = logical < 0 || logical > last;
          if (pastEdge && onSwipePastEdge) {
            scheduleOnRN(onSwipePastEdge, logical < 0 ? 'start' : 'end');
          }
        }
      },
      onFinalize: () => {
        'worklet';
        if (dragOrigin.value !== null) {
          settle(page.value, true);
        }
        finger.value = null;
      },
    };
    return { settle, panConfig };
  }, [
    animatedX,
    axis,
    blocked,
    dragOrigin,
    finger,
    generation,
    last,
    native,
    nativePaging,
    onIndexChange,
    onSwipePastEdge,
    page,
    rtl,
    width,
  ]);
  const pan = usePanGesture(panConfig);
  // 读屏的原生滚动操作可能只产生位置更新，没有手指拖动或惯性结束事件。
  useAnimatedReaction(
    () => ({ x: nativePaging ? nativeOffset.value : -1, width }),
    ({ x, width }, previous) => {
      if (!previous || previous.width !== width || previous.x === x) {
        return;
      }
      if (previous.x < 0 || x < 0 || width <= 0) {
        return;
      }
      if (nativeDragging.value || animatedX.value >= 0) {
        return;
      }
      const destination = Math.round(x / width);
      if (destination !== page.value && Math.abs(x - destination * width) < 1) {
        settle(destination, false);
      }
    }
  );
  const contentWidth = useRef(0);
  const nativePhase = useRef<'idle' | 'dragging' | 'coasting'>('idle');
  const routeKeys = useMemo(() => JSON.stringify(routes.map((route) => route.key)), [routes]);
  const priorKeys = useRef(routeKeys);
  useLayoutEffect(() => {
    if (priorKeys.current === routeKeys) {
      return;
    }
    // 配置变化时重定位到按标识保留的分类，复用尚未离开的列表及滚动位置。
    priorKeys.current = routeKeys;
    nativePhase.current = 'idle';
    nativeDragging.value = false;
    scheduleOnUI(settle, physical, false);
  }, [routeKeys, physical, nativeDragging, settle]);
  const previousNativePaging = useRef(nativePaging);
  useLayoutEffect(() => {
    if (previousNativePaging.current === nativePaging) {
      return;
    }
    previousNativePaging.current = nativePaging;
    if (nativePaging && Platform.OS === 'ios') {
      // 原生滚动事件可能晚于读屏切换，先将指示条和页面对齐到当前分类。
      scheduleOnUI(() => {
        'worklet';
        nativeOffset.value = page.value * width;
        settle(page.value, false);
      });
    } else if (!nativePaging) {
      nativePhase.current = 'idle';
      nativeDragging.value = false;
      scheduleOnUI(() => {
        'worklet';
        scrollTo(native, 0, 0, false);
        settle(page.value, false);
      });
    }
  }, [native, nativeDragging, nativeOffset, nativePaging, page, settle, width]);
  const finishNativeDrag = (offset: number) => {
    if (!nativePaging || nativePhase.current !== 'coasting' || width <= 0) {
      return;
    }
    nativePhase.current = 'idle';
    nativeDragging.value = false;
    const destination = Math.round(offset / width);
    scheduleOnUI(settle, destination, true, offset);
  };
  // iOS 切换读屏时若同时扩宽内容，原生滚动区可能仍按单页宽度把偏移归零。
  const viewportWidth = Platform.OS === 'ios' || nativePaging ? width * tabCount : width;
  const selectPage = (logical: number) => {
    if (nativePaging) {
      nativePhase.current = 'idle';
      nativeDragging.value = false;
    }
    scheduleOnUI(settle, physicalIndex(logical), Math.abs(logical - index) <= 1);
  };
  React.useImperativeHandle(selectPageRef, () => selectPage);
  // 滑动时列表项与手指一起移动，原生 Pressable 仍可能在松手时命中原记录。
  React.useImperativeHandle(
    allowPressRef,
    () => () => nativePaging || axis.value !== 'horizontal',
    [axis, nativePaging]
  );
  const orderedRoutes = rtl ? [...routes].reverse() : routes;
  return (
    <View style={styles.pager} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {!selectPageRef && (
        <View role="tablist" style={[styles.tabBar, { backgroundColor: theme.colors.surface }]}>
          {routes.map((route, logical) => (
            <CategoryTab
              key={route.key}
              route={route}
              index={logical}
              selected={index === logical}
              position={position}
              onPress={() => {
                Keyboard.dismiss();
                selectPage(logical);
              }}
            />
          ))}
          <Reanimated.View
            pointerEvents="none"
            style={[styles.indicatorTab, { width: width / tabCount }, indicatorStyle]}
          >
            <View style={[styles.tabIndicator, { backgroundColor: theme.colors.primary }]} />
          </Reanimated.View>
        </View>
      )}
      <GestureDetector gesture={pan}>
        <View style={styles.pager} collapsable={false}>
          <ScrollView
            ref={native}
            style={styles.pages}
            horizontal
            pagingEnabled
            directionalLockEnabled
            showsHorizontalScrollIndicator={false}
            scrollEnabled={nativePaging}
            scrollEventThrottle={16}
            onContentSizeChange={(nextWidth) => {
              if (nextWidth !== contentWidth.current) {
                contentWidth.current = nextWidth;
                scheduleOnUI(() => {
                  'worklet';
                  settle(page.value, false);
                });
              }
            }}
            onScrollBeginDrag={() => {
              if (!nativePaging) {
                return;
              }
              nativePhase.current = 'dragging';
              nativeDragging.value = true;
              scheduleOnUI(() => {
                'worklet';
                ++generation.value;
                cancelAnimation(animatedX);
                animatedX.value = -1;
              });
              Keyboard.dismiss();
            }}
            onScrollEndDrag={({ nativeEvent }) => {
              if (nativePhase.current !== 'dragging') {
                return;
              }
              nativePhase.current = 'coasting';
              const x = nativeEvent.contentOffset.x;
              const target = nativeEvent.targetContentOffset?.x;
              const atTarget =
                target === undefined ? !nativeEvent.velocity?.x : Math.abs(target - x) <= 1;
              if (atTarget) {
                finishNativeDrag(x);
              }
            }}
            onMomentumScrollEnd={(event) => finishNativeDrag(event.nativeEvent.contentOffset.x)}
          >
            <View style={[styles.viewport, { width: viewportWidth }]}>
              <Reanimated.View style={[styles.strip, { width: width * tabCount }, stripStyle]}>
                {orderedRoutes.map((route, page) => {
                  const logical = physicalIndex(page);
                  const active = index === logical;
                  const nearCurrent = Math.abs(index - logical) <= 1;
                  const nearTarget = movingTo !== null && Math.abs(movingTo - logical) <= 1;
                  const customGrid = imageGrid && route.custom && route.imageOnly;
                  // 连续横滑时目标页可能已经越过实际可见页，按动画位置保留经过的页面。
                  const inView = passing !== null && Math.abs(passing - logical) <= 1;
                  const preload = nearCurrent && !customGrid;
                  const mounted =
                    active || preload || inView || nearTarget || visited.has(route.key);
                  return (
                    <View
                      key={route.key}
                      style={[styles.page, rtl && styles.rtlPage, { width }]}
                      pointerEvents={active && !moving ? 'auto' : 'none'}
                      accessibilityElementsHidden={!active}
                      importantForAccessibility={active ? 'auto' : 'no-hide-descendants'}
                    >
                      {mounted && (
                        <SceneContent route={route} active={active} renderScene={renderScene} />
                      )}
                    </View>
                  );
                })}
              </Reanimated.View>
            </View>
          </ScrollView>
        </View>
      </GestureDetector>
      {!!selectPageRef && (
        <CategoryIndicator
          routes={routes}
          current={passing ?? index}
          position={position}
          moving={indicating}
          width={width}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  pager: { flex: 1 },
  floating: {
    position: 'absolute',
    alignSelf: 'center',
    top: 40,
    flexDirection: 'row',
    borderRadius: 24,
    padding: 5,
    borderWidth: StyleSheet.hairlineWidth,
    boxShadow: [{ offsetX: 0, offsetY: 3, blurRadius: 14, color: '#0000001A' }],
  },
  window: { overflow: 'hidden', borderRadius: 18 },
  measure: { position: 'absolute', opacity: 0 },
  track: { flexDirection: 'row' },
  highlight: { position: 'absolute', start: 0, top: 0, bottom: 0, borderRadius: 18 },
  floatingLabel: {
    textAlign: 'center',
    fontSize: 14,
    fontWeight: '600',
    lineHeight: 34,
    paddingHorizontal: 3,
  },
  // 指示条只在分类栏内置顶，避免穿透分词等页面浮层。
  tabBar: { flexDirection: 'row', isolation: 'isolate' },
  tab: { flex: 1, minHeight: 48, padding: 10, alignItems: 'center', justifyContent: 'center' },
  selectedLabel: { position: 'absolute', top: 0, start: 0, end: 0 },
  label: { fontSize: 14, fontWeight: '500', margin: 4 },
  viewport: { overflow: 'hidden' },
  strip: { flex: 1, flexDirection: 'row', direction: 'ltr' },
  indicatorTab: { position: 'absolute', zIndex: 2, start: 0, bottom: 0, alignItems: 'center' },
  tabIndicator: { height: 3, borderRadius: 1.5, width: 24 },
  pages: { flex: 1, direction: 'ltr' },
  page: { height: '100%', overflow: 'hidden', direction: 'ltr' },
  rtlPage: { direction: 'rtl' },
});
