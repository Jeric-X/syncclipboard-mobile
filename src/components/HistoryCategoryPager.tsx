import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  I18nManager,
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
  useSimultaneousGestures,
  usePanGesture,
  type ComposedGesture,
  type PanGesture,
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
import { historyDragAxis } from './useHistoryGridTouch';

const dismissKeyboard = () => Keyboard.dismiss();

interface CategorySwipe {
  nativePaging: boolean;
  pan: PanGesture;
  block: () => void;
  canPressImage: () => boolean;
}
const SwipeContext = createContext<CategorySwipe | null>(null);
export const useCategorySwipe = () => useContext(SwipeContext);

type AttachGesture = (gesture: ComposedGesture) => () => void;
const ImageGestureContext = createContext<AttachGesture | null>(null);

/** 将图片手势绑定到固定的分页视口，让第二指落在露出的邻页时也能接管。 */
export function useImagePageGesture(gesture: ComposedGesture) {
  const attach = useContext(ImageGestureContext);
  useLayoutEffect(() => attach?.(gesture), [attach, gesture]);
}

function PageViewport({
  children,
  pan,
  imageActive,
}: {
  children: React.ReactNode;
  pan: PanGesture;
  imageActive: boolean;
}) {
  const [imageGesture, setImageGesture] = useState<ComposedGesture>();
  // 分类手势始终在同一检测器上，切页或切换读屏时只更新参与组合的图片手势。
  const gestures = useSimultaneousGestures(
    pan,
    ...(imageActive && imageGesture ? [imageGesture] : [])
  );
  const attach = useCallback<AttachGesture>((gesture) => {
    setImageGesture(gesture);
    return () => setImageGesture((current) => (current === gesture ? undefined : current));
  }, []);
  return (
    <ImageGestureContext.Provider value={attach}>
      <GestureDetector gesture={gestures}>
        <View style={styles.pager} collapsable={false}>
          {children}
        </View>
      </GestureDetector>
    </ImageGestureContext.Provider>
  );
}

interface Scene {
  active: boolean;
  route: Route;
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
  position,
  moving,
  width,
}: {
  routes: Route[];
  position: SharedValue<number>;
  moving: SharedValue<boolean>;
  width: number;
}) {
  const {
    theme: { colors: c },
  } = useTheme();
  const opacity = useSharedValue(0);
  const slot = Math.max(0, Math.min(width - 48, 390)) / routes.length;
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
  const highlight = useAnimatedStyle(() => ({
    transform: [{ translateX: direction * position.value * slot }],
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
      <Reanimated.View
        style={[styles.highlight, { width: slot, backgroundColor: c.localActionFill }, highlight]}
      />
      {routes.map((route, i) => (
        <FloatingLabel
          key={route.key}
          title={route.title}
          width={slot}
          index={i}
          position={position}
        />
      ))}
    </Reanimated.View>
  );
}

function FloatingLabel({
  title,
  index,
  width,
  position,
}: {
  title?: string;
  index: number;
  width: number;
  position: SharedValue<number>;
}) {
  const {
    theme: { colors: c },
  } = useTheme();
  const selected = useAnimatedStyle(() => ({
    opacity: Math.max(0, 1 - Math.abs(position.value - index)),
  }));
  return (
    <View style={{ width }}>
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        style={[styles.floatingLabel, { color: c.recordInk }]}
      >
        {title}
      </Text>
      <Reanimated.Text
        numberOfLines={1}
        adjustsFontSizeToFit
        style={[styles.floatingLabel, styles.selectedLabel, { color: c.localActionText }, selected]}
      >
        {title}
      </Reanimated.Text>
    </View>
  );
}

interface Props {
  allowPressRef?: React.Ref<() => boolean>;
  selectPageRef?: React.Ref<(index: number) => void>;
  navigationState: { index: number; routes: Route[] };
  initialWidth: number;
  nativePaging: boolean;
  onIndexChange: (index: number) => void;
  renderScene: (scene: Scene) => React.ReactNode;
}

/** 分类、横条和页面共用同一个位置；读屏开启时使用原生分页。 */
export function HistoryCategoryPager({
  navigationState,
  selectPageRef,
  allowPressRef,
  initialWidth,
  nativePaging,
  onIndexChange,
  renderScene,
}: Props) {
  const { theme } = useTheme();
  const { routes, index } = navigationState;
  const rtl = I18nManager.isRTL;
  const last = routes.length - 1;
  const physicalIndex = (logical: number) => (rtl ? last - logical : logical);
  const [width, setWidth] = useState(initialWidth);
  const [visited, setVisited] = useState(() => new Set<number>([index]));
  useEffect(() => {
    setVisited((previous) => {
      if (previous.has(index)) {
        return previous;
      }
      return new Set(previous).add(index);
    });
  }, [index]);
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
  const imagePage = physicalIndex(routes.findIndex((route) => route.key === 'Image'));
  const { block, canPressImage, settle, panConfig } = useMemo(() => {
    const prepare = (id: number, logical: number) => {
      if (generation.value !== id) {
        return;
      }
      setMovingTo(logical);
      setVisited((previous) => {
        const next = new Set(previous);
        for (let i = Math.max(0, logical - 1); i <= Math.min(last, logical + 1); i++) {
          next.add(i);
        }
        return next.size === previous.size ? previous : next;
      });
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
        } else if (axis.value === 'vertical' && page.value !== imagePage) {
          // 图片页仍需等待第二指，其他页可直接让原生列表接管。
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
        settle(page.value + step, true);
        if (step !== 0) {
          scheduleOnRN(dismissKeyboard);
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
    const canPressImage = () => {
      'worklet';
      return page.value === imagePage && animatedX.value < 0 && dragOrigin.value === null;
    };
    return { block, canPressImage, settle, panConfig };
  }, [
    animatedX,
    axis,
    blocked,
    dragOrigin,
    finger,
    generation,
    imagePage,
    last,
    native,
    nativePaging,
    onIndexChange,
    page,
    rtl,
    width,
  ]);
  const pan = usePanGesture(panConfig);
  const controls = useMemo(
    () => ({ pan, block, canPressImage, nativePaging }),
    [pan, block, canPressImage, nativePaging]
  );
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
      <SwipeContext.Provider value={controls}>
        <PageViewport
          pan={pan}
          imageActive={
            !nativePaging && routes[index]?.key === 'Image' && (!moving || movingTo === index)
          }
        >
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
                  return (
                    <View
                      key={route.key}
                      style={[styles.page, rtl && styles.rtlPage, { width }]}
                      pointerEvents={active && !moving ? 'auto' : 'none'}
                      accessibilityElementsHidden={!active}
                      importantForAccessibility={active ? 'auto' : 'no-hide-descendants'}
                    >
                      {(visited.has(logical) || Math.abs(index - logical) <= 1) && (
                        <SceneContent route={route} active={active} renderScene={renderScene} />
                      )}
                    </View>
                  );
                })}
              </Reanimated.View>
            </View>
          </ScrollView>
        </PageViewport>
      </SwipeContext.Provider>
      {!!selectPageRef && (
        <CategoryIndicator routes={routes} position={position} moving={indicating} width={width} />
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
  highlight: { position: 'absolute', start: 5, top: 5, bottom: 5, borderRadius: 18 },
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
