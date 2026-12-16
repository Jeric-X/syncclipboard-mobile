import { useContext, useLayoutEffect, useRef } from 'react';
import { useIsFocused } from '@react-navigation/native';
import { I18nManager, StyleSheet, View } from 'react-native';
import { MenuView, type MenuAction, type NativeActionEvent } from '@react-native-menu/menu';
import { useTranslation } from 'react-i18next';
import { MoreHorizontal } from 'react-native-feather';
import { useTheme } from '@/hooks/useTheme';
import { NavigationCoveredContext, NavigationOverlayActiveContext } from './NavigationOverlay';

/** 首页与历史页共用的原生菜单项。 */
export interface MenuItemConfig {
  id: string;
  label: string;
  onPress?: () => void;
  checked?: boolean;
  destructive?: boolean;
  disabled?: boolean;
  submenu?: MenuItemConfig[];
}

interface TopRightMenuProps {
  items: MenuItemConfig[];
  horizontalHitSlop?: number;
  onVisibilityChange?: (visible: boolean) => void;
}

function toAction(item: MenuItemConfig): MenuAction {
  const action: MenuAction = {
    id: item.id,
    title: item.label,
    attributes: { disabled: item.disabled, destructive: item.destructive },
  };
  if (item.checked !== undefined) {
    action.state = item.checked ? 'on' : 'off';
  }
  if (item.submenu) {
    action.subactions = item.submenu.map(toAction);
  }
  return action;
}

/** 让系统以三点按钮为锚点显示菜单，业务操作仍由页面处理。 */
export function TopRightMenu(props: TopRightMenuProps) {
  const focused = useIsFocused();
  const covered = useContext(NavigationCoveredContext);
  const overlayActive = useContext(NavigationOverlayActiveContext);

  // 通知栏或回桌面时交给系统管理。保留锚点，确保返回后仍可操作原生子菜单。
  // 页面切换或被应用内浮层覆盖时则移除锚点，避免触发底层页面的操作。
  if (!focused || covered || overlayActive) {
    return null;
  }
  // 原生弹窗展示打开时的快照。仅菜单内容变化时重建，避免显示过期的同步状态。
  const actions = props.items.map(toAction);
  const menuKey = JSON.stringify(actions);
  return <MenuButton key={menuKey} {...props} actions={actions} />;
}

function MenuButton({
  items,
  actions,
  horizontalHitSlop = 10,
  onVisibilityChange,
}: TopRightMenuProps & { actions: MenuAction[] }) {
  const { theme } = useTheme();
  const { t } = useTranslation();
  const selected = useRef(false);
  useLayoutEffect(() => {
    selected.current = false;
    return () => {
      selected.current = true;
      onVisibilityChange?.(false);
    };
  }, [onVisibilityChange]);

  const selectItem = ({ nativeEvent }: NativeActionEvent) => {
    if (selected.current) {
      return;
    }
    const choices = items.flatMap((item) => item.submenu ?? [item]);
    const item = choices.find((action) => action.id === nativeEvent.event);
    if (!item?.onPress || item.disabled) {
      return;
    }
    selected.current = true;
    item.onPress();
  };

  const accessibility = {
    accessible: true,
    accessibilityRole: 'button',
    accessibilityLabel: t('common.moreOptions'),
  } as const;

  return (
    <MenuView
      preferredMenuElementOrder={onVisibilityChange ? 'fixed' : undefined}
      actions={actions}
      onOpenMenu={() => {
        selected.current = false;
        onVisibilityChange?.(true);
      }}
      onCloseMenu={() => onVisibilityChange?.(false)}
      onPressAction={selectItem}
      themeVariant={theme.isDark ? 'dark' : 'light'}
      isAnchoredToRight={!I18nManager.isRTL}
      hitSlop={{ top: 10, right: horizontalHitSlop, bottom: 10, left: horizontalHitSlop }}
      {...accessibility}
    >
      <View style={styles.headerButton} pointerEvents="none">
        <MoreHorizontal stroke={theme.colors.textSecondary} width={23} height={23} />
      </View>
    </MenuView>
  );
}

const styles = StyleSheet.create({
  headerButton: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
});
