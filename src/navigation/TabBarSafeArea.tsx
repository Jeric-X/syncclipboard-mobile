import { Platform, StyleSheet, View, type ViewProps } from 'react-native';
import { SafeAreaView } from 'react-native-screens/experimental';

/** iOS 内容可延伸到标签栏下方，Android 已在导航器中统一避让底栏。 */
export function contentExtendsUnderTabBar() {
  return Platform.OS === 'ios';
}

/** 仅页面外层启用右侧避让，避免嵌套浮层重复留白。 */
export function TabBarSafeArea({
  bottom = true,
  right = false,
  style,
  children,
  onLayout,
}: Pick<ViewProps, 'children' | 'style' | 'onLayout'> & { bottom?: boolean; right?: boolean }) {
  if (!contentExtendsUnderTabBar()) {
    return children ? <View style={[styles.fill, style]}>{children}</View> : null;
  }

  return (
    <SafeAreaView
      edges={{ bottom, right }}
      style={style}
      onLayout={onLayout}
      pointerEvents={children ? 'auto' : 'none'}
    >
      {children}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
