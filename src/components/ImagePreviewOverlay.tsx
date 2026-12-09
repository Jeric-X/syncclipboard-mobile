import React, { createContext, useContext, useId, useLayoutEffect, useRef, useState } from 'react';
import { AccessibilityInfo, BackHandler, Platform, StyleSheet, View } from 'react-native';

interface Layer {
  id: string;
  allowBackgroundInteraction?: boolean;
  onRestoreAccessibilityFocus?: () => void;
  onRequestClose: () => void;
  children: React.ReactNode;
}

const NavigationOverlayContext = createContext<React.Dispatch<
  React.SetStateAction<Layer | null>
> | null>(null);

/** 业务浮层覆盖整个导航区域；其上方有快捷卡片时，由卡片接管交互。 */
export function ImagePreviewHost({
  children,
  covered = false,
}: React.PropsWithChildren<{ covered?: boolean }>) {
  const [layer, setLayer] = useState<Layer | null>(null);
  const active = !!layer && !layer.allowBackgroundInteraction && !covered;
  const navigationHidden = active || covered;
  const back = useRef(layer?.onRequestClose);
  const pendingFocus = useRef<Layer['onRestoreAccessibilityFocus']>(undefined);
  useLayoutEffect(() => {
    if (layer) {
      pendingFocus.current = layer.onRestoreAccessibilityFocus;
      return;
    }
    const restore = pendingFocus.current;
    if (covered || !restore) {
      return;
    }
    let current = true;
    void AccessibilityInfo.isScreenReaderEnabled().then(
      (enabled) => {
        if (current) {
          pendingFocus.current = undefined;
          if (enabled) {
            restore();
          }
        }
      },
      () => {}
    );
    return () => {
      current = false;
    };
  }, [layer, covered]);
  useLayoutEffect(() => {
    back.current = layer?.onRequestClose;
  }, [layer]);
  useLayoutEffect(() => {
    if (active && Platform.OS === 'android') {
      const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
        back.current?.();
        return true;
      });
      return () => subscription.remove();
    }
  }, [active]);
  return (
    <NavigationOverlayContext.Provider value={setLayer}>
      <View style={styles.fill}>
        <View
          style={styles.fill}
          pointerEvents={navigationHidden ? 'none' : 'auto'}
          accessibilityElementsHidden={navigationHidden}
          importantForAccessibility={navigationHidden ? 'no-hide-descendants' : 'auto'}
        >
          {children}
        </View>
        {layer && (
          <View
            key={layer.id}
            style={StyleSheet.absoluteFill}
            pointerEvents={active ? 'auto' : 'none'}
            accessibilityViewIsModal={active}
            accessibilityElementsHidden={!active}
            importantForAccessibility={active ? 'auto' : 'no-hide-descendants'}
            onAccessibilityEscape={layer.onRequestClose}
          >
            {layer.children}
          </View>
        )}
      </View>
    </NavigationOverlayContext.Provider>
  );
}

export function NavigationOverlay(props: Omit<Layer, 'id'>) {
  const publish = useContext(NavigationOverlayContext);
  const id = useId();
  const mounting = useRef(true);
  if (!publish) {
    throw new Error('NavigationOverlay requires ImagePreviewHost');
  }
  useLayoutEffect(() => {
    const isNew = mounting.current;
    mounting.current = false;
    publish((current) => (isNew || current?.id === id ? { id, ...props } : current));
  }, [publish, id, props]);
  useLayoutEffect(
    () => () => {
      mounting.current = true;
      publish((current) => (current?.id === id ? null : current));
    },
    [publish, id]
  );
  return null;
}

/** 图片预览退场时可立即交还页面交互，底部面板默认持有交互至卸载。 */
export function ImagePreviewOverlay({
  closing,
  ...props
}: Omit<Layer, 'id' | 'allowBackgroundInteraction'> & { closing: boolean }) {
  return <NavigationOverlay {...props} allowBackgroundInteraction={closing} />;
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
