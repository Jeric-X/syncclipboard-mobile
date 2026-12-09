import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Keyboard,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
  Text,
  TouchableOpacity,
} from 'react-native';
import { X } from 'react-native-feather';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/hooks/useTheme';
import { NavigationOverlay } from './ImagePreviewOverlay';

interface BottomSheetOverlayProps {
  visible: boolean;
  onRequestClose: () => void;
  title: string;
  onDismiss?: () => void;
  onRestoreAccessibilityFocus?: () => void;
}

/** 底部面板开场时收起键盘，退场完成并卸载后才交还导航的交互。 */
export function BottomSheetOverlay({
  visible,
  onRequestClose,
  title,
  onDismiss,
  onRestoreAccessibilityFocus,
  children,
}: React.PropsWithChildren<BottomSheetOverlayProps>) {
  const { theme } = useTheme();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const slide = useRef(new Animated.Value(1)).current;
  const [sheetHeight, setSheetHeight] = useState(0);
  const distance = sheetHeight || height;
  const translateY = useMemo(() => Animated.multiply(slide, distance), [slide, distance]);
  const opacity = useMemo(() => Animated.subtract(1, slide), [slide]);
  const [present, setPresent] = useState(visible);

  const mounted = visible || present;
  const wasMounted = useRef(mounted);
  useLayoutEffect(() => {
    const dismissed = wasMounted.current && !mounted;
    wasMounted.current = mounted;
    if (dismissed) {
      onDismiss?.();
    }
  }, [mounted, onDismiss]);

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
    let current = true;
    let animation: Animated.CompositeAnimation | undefined;
    const transition = (reduceMotion: boolean) => {
      if (!current) {
        return;
      }
      const target = visible ? 0 : 1;
      const complete = () => {
        if (current && !visible) {
          slide.setValue(1);
          setSheetHeight(0);
          setPresent(false);
        }
      };
      if (reduceMotion) {
        slide.setValue(target);
        complete();
        return;
      }
      animation = Animated.timing(slide, {
        toValue: target,
        duration: 260,
        easing: visible ? Easing.out(Easing.cubic) : Easing.inOut(Easing.cubic),
        useNativeDriver: true,
      });
      animation.start(complete);
    };
    void AccessibilityInfo.isReduceMotionEnabled().then(transition, () => transition(false));
    return () => {
      current = false;
      animation?.stop();
    };
  }, [mounted, visible, slide, ready]);

  if (!mounted) {
    return null;
  }

  const requestClose = () => {
    if (visible) {
      onRequestClose();
    }
  };
  const handleLayout = (event: LayoutChangeEvent) => {
    setSheetHeight(event.nativeEvent.layout.height);
  };
  return (
    <NavigationOverlay
      onRequestClose={requestClose}
      onRestoreAccessibilityFocus={onRestoreAccessibilityFocus}
    >
      <View
        pointerEvents={visible ? 'auto' : 'none'}
        accessibilityElementsHidden={!visible}
        importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
        style={styles.container}
      >
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.backdrop, opacity }]}
        />
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={requestClose} />
        <Animated.View
          onLayout={handleLayout}
          style={[
            styles.sheet,
            {
              backgroundColor: theme.colors.surface,
              paddingBottom: Math.max(insets.bottom, 16),
              transform: [{ translateY }],
            },
          ]}
        >
          <View style={[styles.handle, { backgroundColor: theme.colors.divider }]} />
          <View style={styles.header}>
            <Text style={[styles.title, { color: theme.colors.text }]}>{title}</Text>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={t('common.close')}
              style={[styles.closeButton, { backgroundColor: theme.colors.background }]}
              onPress={requestClose}
            >
              <X color={theme.colors.textSecondary} width={20} height={20} />
            </TouchableOpacity>
          </View>
          {children}
        </Animated.View>
      </View>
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
  closeButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
