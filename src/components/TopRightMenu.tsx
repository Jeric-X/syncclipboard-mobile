import { type ReactElement, useContext, useLayoutEffect, useRef } from 'react';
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
  displayInline?: boolean;
}

interface TopRightMenuProps {
  items: MenuItemConfig[];
  icon?: ReactElement;
  accessibilityLabel?: string;
  horizontalHitSlop?: number;
  keepIconMounted?: boolean;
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
    action.displayInline = item.displayInline;
  }
  return action;
}

/** 让系统以传入的按钮或默认三点图标为锚点，业务操作仍由页面处理。 */
export function TopRightMenu(props: TopRightMenuProps) {
  const focused = useIsFocused();
  const covered = useContext(NavigationCoveredContext);
  const overlayActive = useContext(NavigationOverlayActiveContext);

  // 页面失焦或被浮层覆盖时卸载原生菜单，避免旧菜单继续触发操作。
  let button = null;
  if (focused && !covered && !overlayActive) {
    // 原生弹窗展示打开时的快照。仅菜单内容变化时重建，避免显示过期的同步状态。
    const actions = props.items.map(toAction);
    button = <MenuButton key={JSON.stringify(actions)} {...props} actions={actions} />;
  }

  if (!props.keepIconMounted) {
    return button;
  }
  // Android 切页动画早于焦点通知，图标独立于原生菜单，避免切回来时短暂留白。
  return (
    <View pointerEvents="box-none">
      {props.icon ?? <MenuIcon />}
      {button}
    </View>
  );
}

function MenuIcon() {
  const { theme } = useTheme();
  return (
    <View style={styles.headerButton} pointerEvents="none">
      <MoreHorizontal stroke={theme.colors.textSecondary} width={23} height={23} />
    </View>
  );
}

function MenuButton({
  items,
  actions,
  icon,
  accessibilityLabel,
  horizontalHitSlop = 10,
  keepIconMounted,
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
    accessibilityLabel: accessibilityLabel ?? t('common.moreOptions'),
  } as const;

  return (
    <MenuView
      style={keepIconMounted ? StyleSheet.absoluteFill : undefined}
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
      {!keepIconMounted && (icon ?? <MenuIcon />)}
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
