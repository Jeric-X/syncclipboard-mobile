import type { NativeBottomTabNavigationOptions } from '@react-navigation/bottom-tabs/unstable';
import type { ReactElement } from 'react';
import { Platform } from 'react-native';

/** 菜单与相邻状态共用一个导航栏项，iOS 26 起隐藏整组的玻璃背景。 */
export function headerMenuOptions(
  element: ReactElement | null
): Pick<NativeBottomTabNavigationOptions, 'headerRight' | 'unstable_headerRightItems'> {
  const hasGlassBackground = Platform.OS === 'ios' && Number.parseInt(Platform.Version, 10) >= 26;
  if (!hasGlassBackground) {
    return { headerRight: () => element };
  }

  return {
    unstable_headerRightItems: () =>
      element ? [{ type: 'custom', element, hidesSharedBackground: true }] : [],
  };
}
