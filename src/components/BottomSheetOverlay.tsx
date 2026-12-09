import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Keyboard,
  Pressable,
  StyleSheet,
  useWindowDimensions,
} from 'react-native';
import { NavigationOverlay } from './ImagePreviewOverlay';

interface BottomSheetOverlayProps {
  visible: boolean;
  onRequestClose: () => void;
  backdropColor: string;
  onRestoreAccessibilityFocus?: () => void;
}

/** 底部面板开场时收起键盘，退场完成并卸载后才交还导航的交互。 */
export function BottomSheetOverlay({
  visible,
  onRequestClose,
  backdropColor,
  onRestoreAccessibilityFocus,
  children,
}: React.PropsWithChildren<BottomSheetOverlayProps>) {
  const { height } = useWindowDimensions();
  const slide = useRef(new Animated.Value(1)).current;
  const translateY = useMemo(() => Animated.multiply(slide, height), [slide, height]);
  const [present, setPresent] = useState(visible);

  const mounted = visible || present;
  useLayoutEffect(() => {
    if (!mounted) {
      return;
    }
    if (visible) {
      Keyboard.dismiss();
      setPresent(true);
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
        easing: Easing.inOut(Easing.cubic),
        useNativeDriver: true,
      });
      animation.start(complete);
    };
    void AccessibilityInfo.isReduceMotionEnabled().then(transition, () => transition(false));
    return () => {
      current = false;
      animation?.stop();
    };
  }, [mounted, visible, slide]);

  if (!mounted) {
    return null;
  }

  const requestClose = () => {
    if (visible) {
      onRequestClose();
    }
  };
  return (
    <NavigationOverlay
      onRequestClose={requestClose}
      onRestoreAccessibilityFocus={onRestoreAccessibilityFocus}
    >
      <Animated.View
        pointerEvents={visible ? 'auto' : 'none'}
        accessibilityElementsHidden={!visible}
        importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
        style={[styles.sheet, { backgroundColor: backdropColor, transform: [{ translateY }] }]}
      >
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={requestClose} />
        {children}
      </Animated.View>
    </NavigationOverlay>
  );
}

const styles = StyleSheet.create({
  sheet: { flex: 1, justifyContent: 'flex-end' },
});
