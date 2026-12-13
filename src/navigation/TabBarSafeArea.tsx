import React from 'react';
import { Platform, StyleSheet, View, type ViewProps } from 'react-native';
import { SafeAreaView } from 'react-native-screens/experimental';

/** iOS 使用系统标签栏，Android 的自绘底栏已在页面布局外占位。 */
export function usesNativeTabs() {
  return Platform.OS === 'ios';
}

/** 固定控件在页面底部避让原生栏，滚动内容则在列表末尾留白。 */
export function TabBarSafeArea({
  bottom = true,
  style,
  children,
  onLayout,
}: Pick<ViewProps, 'children' | 'style' | 'onLayout'> & { bottom?: boolean }) {
  if (!usesNativeTabs()) {
    return children ? <View style={[styles.fill, style]}>{children}</View> : null;
  }

  return (
    <SafeAreaView
      edges={{ bottom }}
      style={style}
      onLayout={onLayout}
      pointerEvents={children ? 'auto' : 'none'}
    >
      {children}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
