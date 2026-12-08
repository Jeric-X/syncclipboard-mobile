import React, { createContext, useContext, useId, useLayoutEffect, useRef, useState } from 'react';
import { BackHandler, Platform, StyleSheet, View } from 'react-native';

interface Layer {
  id: string;
  closing: boolean;
  onRequestClose: () => void;
  children: React.ReactNode;
}

const PreviewContext = createContext<React.Dispatch<React.SetStateAction<Layer | null>> | null>(
  null
);

/** 预览覆盖整个导航区域。退场动画继续绘制，触摸和辅助功能立即交还当前页面。 */
export function ImagePreviewHost({ children }: React.PropsWithChildren) {
  const [layer, setLayer] = useState<Layer | null>(null);
  const active = !!layer && !layer.closing;
  const back = useRef(layer?.onRequestClose);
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
    <PreviewContext.Provider value={setLayer}>
      <View style={styles.fill}>
        <View
          style={styles.fill}
          pointerEvents={active ? 'none' : 'auto'}
          accessibilityElementsHidden={active}
          importantForAccessibility={active ? 'no-hide-descendants' : 'auto'}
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
    </PreviewContext.Provider>
  );
}

export function ImagePreviewOverlay(props: Omit<Layer, 'id'>) {
  const publish = useContext(PreviewContext);
  const id = useId();
  const mounting = useRef(true);
  if (!publish) {
    throw new Error('ImagePreviewOverlay requires ImagePreviewHost');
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
