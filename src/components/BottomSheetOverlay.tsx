import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  BackHandler,
  FlatList,
  type FlatListProps,
  ScrollView,
  type ScrollViewInstance,
  type ScrollViewProps,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
  Text,
  TouchableOpacity,
} from 'react-native';
import {
  GestureDetector,
  GestureStateManager,
  type PanGesture,
  useNativeGesture,
  usePanGesture,
} from 'react-native-gesture-handler';
import Animated, {
  type SharedValue,
  useAnimatedRef,
  useScrollOffset,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { X } from 'react-native-feather';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/hooks/useTheme';
import { NavigationOverlay } from './NavigationOverlay';

const SheetScrollContext = React.createContext<{
  pan: PanGesture;
  scrolling: SharedValue<boolean>;
} | null>(null);

/** 仅触摸到的滚动区参与判断，按下时没到顶部就把整次拖动留给列表。 */
export function BottomSheetScrollView({
  ref,
  ...props
}: ScrollViewProps & React.RefAttributes<ScrollViewInstance>) {
  const context = React.useContext(SheetScrollContext);
  const scrolling = context?.scrolling;
  const scroll = useAnimatedRef<ScrollViewInstance>();
  const offset = useScrollOffset(scroll);
  React.useImperativeHandle(ref, () => scroll.current!, [scroll]);
  const native = useNativeGesture({
    requireToFail: context?.pan,
    // 像原生列表一样，手指拖出分词预览等较窄区域后仍能继续滚动。
    shouldCancelWhenOutside: false,
    onTouchesDown: (event) => {
      if (scrolling && event.numberOfTouches === 1) {
        scrolling.value = offset.value > 0;
      }
    },
  });
  return (
    <GestureDetector gesture={native}>
      <ScrollView scrollEventThrottle={16} {...props} ref={scroll} />
    </GestureDetector>
  );
}

function renderSheetScrollView(props: ScrollViewProps) {
  return <BottomSheetScrollView {...props} />;
}

/** 复用同一滚动区，保留 FlatList 的虚拟化和滚动事件。 */
export function BottomSheetFlatList<T>(
  props: Omit<FlatListProps<T>, 'renderScrollComponent'> & React.RefAttributes<FlatList<T>>
) {
  return <FlatList {...props} renderScrollComponent={renderSheetScrollView} />;
}

type SheetPresentation =
  // 页面内面板由父页面挂载，安全区由所在页面处理。
  | { inline: true; onDismiss: () => void }
  // 覆盖导航的面板由外部控制，退场前继续占用浮层宿主。
  | {
      inline?: false;
      visible: boolean;
      onRequestClose: () => void;
      onDismiss?: () => void;
      onRestoreAccessibilityFocus?: () => void;
    };

type BottomSheetOverlayProps = React.PropsWithChildren<
  SheetPresentation & {
    title: string;
    headerActions?: React.ReactNode;
    keyboardAware?: boolean;
    dismissDisabled?: boolean;
    /** 内容区有二维拖动控件时，只允许从顶部拖动面板。 */
    dragFromHeaderOnly?: boolean;
    /** 下滑关闭被校验或写入错误阻止时，恢复面板原位。 */
    restoreKey?: object;
  }
>;

/** 页面内和覆盖导航的底部面板共用布局、进退场和关闭时序。 */
export function BottomSheetOverlay(props: BottomSheetOverlayProps) {
  const { inline, title, headerActions, children, onDismiss } = props;
  const { theme } = useTheme();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const [inlineOpen, setInlineOpen] = useState(true);
  const visible = inline ? inlineOpen : props.visible;
  const [present, setPresent] = useState(visible);
  const [sheetHeight, setSheetHeight] = useState(0);
  const slide = useSharedValue(1);
  const backdrop = useSharedValue(0);
  const scrolling = useSharedValue(false);
  const dragStart = useSharedValue<number | null>(null);
  const motion = useSharedValue(ReduceMotion.System);
  const distance = sheetHeight || height;
  const slideStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: slide.value * distance }],
  }));
  const backdropStyle = useAnimatedStyle(() => ({ opacity: backdrop.value }));

  const mounted = visible || present;
  const wasMounted = useRef(mounted);
  useLayoutEffect(() => {
    const dismissed = wasMounted.current && !mounted;
    wasMounted.current = mounted;
    if (dismissed) {
      onDismiss?.();
    }
  }, [mounted, onDismiss]);

  useEffect(() => {
    if (Platform.OS !== 'android' || !inline || !mounted) {
      return;
    }
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!props.dismissDisabled) {
        setInlineOpen(false);
      }
      return true;
    });
    return () => subscription.remove();
  }, [inline, mounted, props.dismissDisabled]);

  const ready = sheetHeight > 0;
  useLayoutEffect(() => {
    if (visible) {
      Keyboard.dismiss();
      setPresent(true);
    }
  }, [visible]);

  useLayoutEffect(() => {
    if (!mounted || (visible && !ready)) {
      return;
    }
    dragStart.value = null;
    scrolling.value = false;
    // 快速重开时，上一轮退场可能仍在 UI 线程排队，不能让它卸载新面板。
    let current = true;
    const complete = () => {
      if (current && !visible) {
        slide.value = 1;
        backdrop.value = 0;
        setSheetHeight(0);
        setPresent(false);
      }
    };
    const transition = (reduceMotion?: boolean) => {
      if (!current) {
        return;
      }
      if (reduceMotion) {
        motion.value = ReduceMotion.Always;
        slide.value = visible ? 0 : 1;
        backdrop.value = visible ? 1 : 0;
        complete();
        return;
      }
      const timing = {
        duration: visible ? 300 : 250,
        // 系统已返回当前偏好时，避免再次读取 Reanimated 启动时缓存的值。
        reduceMotion: reduceMotion === false ? ReduceMotion.Never : ReduceMotion.System,
      };
      motion.value = timing.reduceMotion;
      const fade = Easing.inOut(Easing.ease);
      if (visible) {
        slide.value = withTiming(0, { ...timing, easing: Easing.out(Easing.cubic) });
        backdrop.value = withTiming(1, { ...timing, easing: fade });
      } else {
        backdrop.value = withTiming(0, { ...timing, easing: fade });
        slide.value = withTiming(1, { ...timing, easing: Easing.in(Easing.cubic) }, () => {
          // 即使外部浮层中断了动画，也要完成仍有效的关闭请求。
          scheduleOnRN(complete);
        });
      }
    };
    void AccessibilityInfo.isReduceMotionEnabled().then(transition, () => transition());
    return () => {
      current = false;
    };
  }, [mounted, visible, slide, backdrop, ready, scrolling, dragStart, motion, props.restoreKey]);

  const requestClose = () => {
    if (props.dismissDisabled) {
      return;
    }
    if (inline) {
      setInlineOpen(false);
    } else if (visible) {
      props.onRequestClose();
    }
  };
  const pan = usePanGesture({
    enabled: visible && ready && !props.dismissDisabled,
    hitSlop: props.dragFromHeaderOnly ? { top: 0, height: 72 } : undefined,
    maxPointers: 1,
    activeOffsetY: 8,
    failOffsetY: -6,
    failOffsetX: [-12, 12],
    onTouchesMove: (event) => {
      if (scrolling.value) {
        GestureStateManager.fail(event.handlerTag);
      }
    },
    onActivate: () => {
      dragStart.value = slide.value;
    },
    onUpdate: (event) => {
      if (dragStart.value === null) {
        return;
      }
      const progress = dragStart.value + event.translationY / distance;
      slide.value = Math.max(0, Math.min(1, progress));
      backdrop.value = 1 - slide.value;
    },
    onDeactivate: (event) => {
      if (dragStart.value === null) {
        return;
      }
      dragStart.value = null;
      const farEnough = event.translationY >= Math.min(96, distance * 0.3);
      const flick = event.translationY >= 24 && event.velocityY >= 900;
      if (!event.canceled && (farEnough || flick)) {
        scheduleOnRN(requestClose);
        return;
      }
      const timing = { duration: 180, reduceMotion: motion.value };
      slide.value = withTiming(0, timing);
      backdrop.value = withTiming(1, timing);
    },
    onFinalize: () => {
      scrolling.value = false;
    },
  });

  if (!mounted) {
    return null;
  }

  const content = (
    <View
      pointerEvents={visible ? 'auto' : 'box-only'}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
      style={styles.container}
    >
      <Animated.View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.backdrop }, backdropStyle]}
      />
      <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={requestClose} />
      <GestureDetector gesture={pan}>
        <Animated.View
          onLayout={(event) => setSheetHeight(event.nativeEvent.layout.height)}
          style={[
            styles.sheet,
            { backgroundColor: theme.colors.surface },
            inline
              ? [styles.inlineSheet, { height: height * 0.75 }]
              : { paddingBottom: Math.max(insets.bottom, 16) },
            slideStyle,
          ]}
        >
          <View style={[styles.handle, { backgroundColor: theme.colors.divider }]} />
          <View style={styles.header}>
            <Text style={[styles.title, { color: theme.colors.text }]}>{title}</Text>
            {headerActions}
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={t('common.close')}
              style={
                inline
                  ? styles.closeTextButton
                  : [styles.closeButton, { backgroundColor: theme.colors.background }]
              }
              disabled={props.dismissDisabled}
              onPress={requestClose}
            >
              {inline ? (
                <Text style={[styles.closeText, { color: theme.colors.primary }]}>
                  {t('common.close')}
                </Text>
              ) : (
                <X color={theme.colors.textSecondary} width={20} height={20} />
              )}
            </TouchableOpacity>
          </View>
          <SheetScrollContext.Provider value={{ pan, scrolling }}>
            {children}
          </SheetScrollContext.Provider>
        </Animated.View>
      </GestureDetector>
    </View>
  );
  if (inline) {
    return content;
  }
  return (
    <NavigationOverlay
      onRequestClose={requestClose}
      onRestoreAccessibilityFocus={props.onRestoreAccessibilityFocus}
    >
      {props.keyboardAware ? (
        <KeyboardAvoidingView style={styles.container} behavior="padding">
          {content}
        </KeyboardAvoidingView>
      ) : (
        content
      )}
    </NavigationOverlay>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    maxHeight: '75%',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingTop: 8,
  },
  inlineSheet: { maxHeight: '100%' },
  handle: { width: 38, height: 4, borderRadius: 2, alignSelf: 'center', marginVertical: 4 },
  header: {
    minHeight: 60,
    paddingHorizontal: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 16,
  },
  title: { flex: 1, fontSize: 18, fontWeight: '700' },
  closeTextButton: { paddingVertical: 8 },
  closeText: { fontSize: 16, fontWeight: '500' },
  closeButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
