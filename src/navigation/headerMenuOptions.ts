import type { NativeBottomTabNavigationOptions } from '@react-navigation/bottom-tabs/unstable';
import type { ReactElement } from 'react';
import { Platform } from 'react-native';

/** iOS 26 起将菜单单独放在最右侧，仅隐藏它的玻璃背景，保留相邻操作的系统样式。 */
export function headerMenuOptions(
  menu: ReactElement | null,
  renderGroup?: (menu: ReactElement | null) => ReactElement | null
): Pick<NativeBottomTabNavigationOptions, 'headerRight' | 'unstable_headerRightItems'> {
  const hasGlassBackground = Platform.OS === 'ios' && Number.parseInt(Platform.Version, 10) >= 26;
  if (!hasGlassBackground) {
    return { headerRight: () => (menu && renderGroup ? renderGroup(menu) : menu) };
  }

  return {
    unstable_headerRightItems: () => {
      if (!menu) {
        return [];
      }
      const menuItem = { type: 'custom' as const, element: menu, hidesSharedBackground: true };
      const group = renderGroup?.(null);
      return group ? [{ type: 'custom', element: group }, menuItem] : [menuItem];
    },
  };
}
