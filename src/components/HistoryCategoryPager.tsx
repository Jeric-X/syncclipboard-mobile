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
import { Animated, I18nManager, Keyboard, ScrollView, StyleSheet, View } from 'react-native';
import {
  Gesture,
  GestureDetector,
  type GestureType,
  type ComposedGesture,
} from 'react-native-gesture-handler';
import {
  cancelAnimation,
  scrollTo,
  useAnimatedReaction,
  useAnimatedRef,
  useScrollOffset,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';
import type { Route, TabView } from 'react-native-tab-view';

type PageGesture = GestureType | ComposedGesture;
type AttachGesture = (gesture: PageGesture) => () => void;
const ImageGestureContext = createContext<AttachGesture | null>(null);

/** 将图片手势绑定到固定的分页视口，让第二指落在露出的邻页时也能接管。 */
export function useImagePageGesture(gesture: PageGesture) {
  const attach = useContext(ImageGestureContext);
  useLayoutEffect(() => attach?.(gesture), [attach, gesture]);
}

function PageViewport({
  children,
  imageActive,
}: {
  children: React.ReactNode;
  imageActive: boolean;
}) {
  const [imageGesture, setImageGesture] = useState<PageGesture>();
  const inactive = useMemo(() => Gesture.Manual().enabled(false), []);
  const attach = useCallback<AttachGesture>((gesture) => {
    setImageGesture(gesture);
    return () => setImageGesture((current) => (current === gesture ? undefined : current));
  }, []);
  return (
    <ImageGestureContext.Provider value={attach}>
      <GestureDetector gesture={imageActive && imageGesture ? imageGesture : inactive}>
        <View style={styles.pager} collapsable={false}>
          {children}
        </View>
      </GestureDetector>
    </ImageGestureContext.Provider>
  );
}

interface Scene {
  route: Route;
  dragImagePage: (distance: number) => void;
  settleImagePage: (direction: number) => void;
}

interface Props {
  navigationState: { index: number; routes: Route[] };
  initialWidth: number;
  nativeImageSwipe: boolean;
  onIndexChange: (index: number) => void;
  renderTabBar: NonNullable<React.ComponentProps<typeof TabView>['renderTabBar']>;
  renderScene: (scene: Scene) => React.ReactNode;
}

/** 图片手势与原生分页共用同一个滚动位置，拖动时露出相邻列表的实际内容。 */
export function HistoryCategoryPager({
  navigationState,
  initialWidth,
  nativeImageSwipe,
  onIndexChange,
  renderTabBar,
  renderScene,
}: Props) {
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
  const scroller = useRef<ScrollView | null>(null);
  const native = useAnimatedRef<NonNullable<ReturnType<ScrollView['getNativeScrollRef']>>>();
  const attachScroll = useCallback(
    (view: ScrollView | null) => {
      scroller.current = view;
      const host = view?.getNativeScrollRef();
      if (host) {
        native(host);
      }
    },
    [native]
  );
  const physical = physicalIndex(index);
  const activePage = useRef(physical);
  activePage.current = physical;
  const initialX = useRef(new Animated.Value(physical * initialWidth)).current;
  const position = useMemo(
    () =>
      initialX.interpolate({
        inputRange: [0, Math.max(1, width * last)],
        outputRange: rtl ? [last, 0] : [0, last],
        extrapolate: 'clamp',
      }),
    [initialX, last, rtl, width]
  );
  const trackScroll = useMemo(
    () =>
      Animated.event([{ nativeEvent: { contentOffset: { x: initialX } } }], {
        useNativeDriver: true,
      }),
    [initialX]
  );
  const nativeDrag = useRef(false);
  const actualX = useScrollOffset(native);
  const animatedX = useSharedValue(-1);
  const imageSwipeLocked = useSharedValue(false);
  const imageDragX = useSharedValue<number | null>(null);
  const navigationId = useSharedValue(0);
  const [imageMoving, setImageMoving] = useState(false);
  const imageIndex = routes.findIndex((route) => route.key === 'Image');
  const finishNavigation = (id: number, logical: number, target: number, leavingImage: boolean) => {
    if (navigationId.value !== id) {
      return;
    }
    imageSwipeLocked.value = logical !== imageIndex;
    initialX.setValue(target);
    if (leavingImage) {
      Keyboard.dismiss();
      onIndexChange(logical);
    }
    setImageMoving(false);
  };
  useAnimatedReaction(
    () => animatedX.value,
    (offset) => {
      if (offset >= 0) {
        scrollTo(native, offset, 0, false);
      }
    }
  );
  // 横拖和松手吸附在同一 UI 线程上完成；JS 只在到站时同步分类。
  const animatePage = (logical: number, releasedAt?: number) => {
    'worklet';
    const page = rtl ? last - logical : logical;
    const target = page * width;
    const adjacent = Math.abs(logical - index) <= 1;
    const leavingImage = index === imageIndex && logical !== imageIndex;
    const id = ++navigationId.value;
    imageSwipeLocked.value = true;
    cancelAnimation(animatedX);
    const start = releasedAt ?? imageDragX.value ?? actualX.value;
    imageDragX.value = null;
    const finish = () => {
      scrollTo(native, target, 0, false);
      animatedX.value = -1;
      scheduleOnRN(finishNavigation, id, logical, target, leavingImage);
    };
    if (!adjacent || Math.abs(start - target) <= 1) {
      finish();
      return;
    }
    animatedX.value = start;
    animatedX.value = withTiming(target, { duration: 230 }, (finished) => {
      if (finished && navigationId.value === id) {
        finish();
      }
    });
  };
  const contentWidth = useRef(0);
  const jumpToIndex = (logical: number, releasedAt?: number) => {
    if (logical < 0 || logical > last) {
      return;
    }
    const imageArrival = logical === imageIndex;
    const leavingImage = index === imageIndex && !imageArrival;
    nativeDrag.current = false;
    setImageMoving(imageArrival || leavingImage);
    scheduleOnUI(animatePage, logical, releasedAt);
    if (logical !== index && !leavingImage) {
      Keyboard.dismiss();
      onIndexChange(logical);
    }
  };
  const finishPage = (offset: number) => {
    if (!nativeDrag.current || width <= 0) {
      return;
    }
    const page = Math.max(0, Math.min(last, Math.round(offset / width)));
    nativeDrag.current = false;
    const logical = physicalIndex(page);
    if (Math.abs(offset - page * width) > 1) {
      jumpToIndex(logical, offset);
      return;
    }
    imageSwipeLocked.value = logical !== imageIndex;
    onIndexChange(logical);
  };
  const imagePage = physicalIndex(imageIndex);
  const manualImageSwipe = !nativeImageSwipe && index === imageIndex;
  const dragImagePage = (distance: number) => {
    'worklet';
    if (manualImageSwipe && !imageSwipeLocked.value) {
      const drag = Math.max(-width, Math.min(width, distance));
      const offset = Math.max(0, Math.min(width * last, imagePage * width - drag));
      imageDragX.value = distance === 0 ? null : offset;
      scrollTo(native, offset, 0, false);
    }
  };
  const settleImagePage = (direction: number) => {
    'worklet';
    if (!manualImageSwipe || imageSwipeLocked.value) {
      return;
    }
    // 松手后立即交出横向位移，迟到的移动事件不能覆盖吸附终点。
    const next = imageIndex + (rtl ? -direction : direction);
    scheduleOnRN(setImageMoving, true);
    animatePage(Math.max(0, Math.min(last, next)));
  };
  const orderedRoutes = rtl ? [...routes].reverse() : routes;
  return (
    <View style={styles.pager} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {renderTabBar({
        navigationState,
        options: undefined,
        position,
        layout: { width, height: 0 },
        jumpTo: (key) => jumpToIndex(routes.findIndex((route) => route.key === key)),
      })}
      <PageViewport imageActive={manualImageSwipe && !imageMoving}>
        <Animated.ScrollView
          ref={attachScroll}
          style={styles.pages}
          horizontal
          pagingEnabled
          directionalLockEnabled
          showsHorizontalScrollIndicator={false}
          scrollEnabled={!manualImageSwipe && !imageMoving}
          scrollEventThrottle={16}
          onScroll={trackScroll}
          onContentSizeChange={(nextWidth) => {
            if (nextWidth !== contentWidth.current) {
              contentWidth.current = nextWidth;
              imageSwipeLocked.value = index !== imageIndex;
              imageDragX.value = null;
              navigationId.value++;
              cancelAnimation(animatedX);
              animatedX.value = -1;
              setImageMoving(false);
              scroller.current?.scrollTo({ x: activePage.current * width, animated: false });
            }
          }}
          onScrollBeginDrag={() => {
            if (manualImageSwipe || imageMoving) {
              return;
            }
            navigationId.value++;
            cancelAnimation(animatedX);
            animatedX.value = -1;
            nativeDrag.current = true;
            setImageMoving(false);
            Keyboard.dismiss();
          }}
          onScrollEndDrag={({ nativeEvent }) => {
            const x = nativeEvent.contentOffset.x;
            const target = nativeEvent.targetContentOffset?.x;
            const atTarget =
              target === undefined ? !nativeEvent.velocity?.x : Math.abs(target - x) <= 1;
            if (atTarget) {
              finishPage(x);
            }
          }}
          onMomentumScrollEnd={(event) => finishPage(event.nativeEvent.contentOffset.x)}
        >
          {orderedRoutes.map((route, page) => {
            const logical = physicalIndex(page);
            const active = index === logical;
            return (
              <View
                key={route.key}
                style={[styles.page, rtl && styles.rtlPage, { width }]}
                accessibilityElementsHidden={!active}
                importantForAccessibility={active ? 'auto' : 'no-hide-descendants'}
              >
                {(visited.has(logical) || Math.abs(index - logical) <= 1) &&
                  renderScene({ route, dragImagePage, settleImagePage })}
              </View>
            );
          })}
        </Animated.ScrollView>
      </PageViewport>
    </View>
  );
}

const styles = StyleSheet.create({
  pager: { flex: 1 },
  pages: { flex: 1, direction: 'ltr' },
  page: { height: '100%', overflow: 'hidden', direction: 'ltr' },
  rtlPage: { direction: 'rtl' },
});
