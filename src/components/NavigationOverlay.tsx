import React, { createContext, useContext, useId, useLayoutEffect, useRef, useState } from 'react';
import { AccessibilityInfo, BackHandler, Platform, StyleSheet, View } from 'react-native';

interface Layer {
  id: string;
  allowBackgroundInteraction?: boolean;
  onRestoreAccessibilityFocus?: () => void;
  onRequestClose: () => void;
  onDismiss?: () => void;
  children: React.ReactNode;
}

/** 导航内容被快捷卡片等上层界面覆盖时，编辑页暂停接收输入。 */
export const NavigationCoveredContext = createContext(false);

/** 业务浮层接管返回键时，底层页面暂停监听，页面同步仍按原有焦点规则执行。 */
export const NavigationOverlayActiveContext = createContext(false);

// 仅最外层注册系统返回键，逐层转交给最上面的浮层，避免快捷卡片退出时改变监听顺序。
const NestedBackContext = createContext<React.RefObject<(() => void) | null> | null>(null);

const NavigationOverlayContext = createContext<React.Dispatch<
  React.SetStateAction<Layer | null>
> | null>(null);

/** 业务浮层覆盖整个导航区域；其上方有快捷卡片时，由卡片接管交互。 */
export function NavigationOverlayHost({
  children,
  covered = false,
}: React.PropsWithChildren<{ covered?: boolean }>) {
  const [layer, setLayer] = useState<Layer | null>(null);
  const active = !!layer && !layer.allowBackgroundInteraction && !covered;
  const navigationHidden = active || covered;
  const parentBack = useContext(NestedBackContext);
  const childBack = useRef<(() => void) | null>(null);
  const back = useRef(layer?.onRequestClose);
  const previousLayer = useRef<Layer | null>(null);
  useLayoutEffect(() => {
    const previous = previousLayer.current;
    previousLayer.current = layer;
    if (previous && previous.id !== layer?.id) {
      previous.onDismiss?.();
    }
  }, [layer]);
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
    if (!active || Platform.OS !== 'android') {
      return;
    }
    const handleBack = () => {
      const close = childBack.current ?? back.current;
      close?.();
      return true;
    };
    if (parentBack) {
      parentBack.current = handleBack;
      return () => {
        parentBack.current = null;
      };
    }
    const subscription = BackHandler.addEventListener('hardwareBackPress', handleBack);
    return () => subscription.remove();
  }, [active, parentBack]);
  return (
    <NavigationOverlayContext.Provider value={setLayer}>
      <View style={styles.fill}>
        <View
          style={styles.fill}
          pointerEvents={navigationHidden ? 'none' : 'auto'}
          accessibilityElementsHidden={navigationHidden}
          importantForAccessibility={navigationHidden ? 'no-hide-descendants' : 'auto'}
        >
          <NavigationCoveredContext.Provider value={covered}>
            <NavigationOverlayActiveContext.Provider value={active}>
              {children}
            </NavigationOverlayActiveContext.Provider>
          </NavigationCoveredContext.Provider>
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
            <NestedBackContext.Provider value={childBack}>
              {layer.children}
            </NestedBackContext.Provider>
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
    throw new Error('NavigationOverlay requires NavigationOverlayHost');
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

const styles = StyleSheet.create({ fill: { flex: 1 } });
