/**
 * Top Right Menu Component
 * 右上角菜单组件 - 用于首页和历史记录页面
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  AppState,
  I18nManager,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type ViewInstance,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useTranslation } from 'react-i18next';
import { MoreVertical, ChevronRight } from 'react-native-feather';
import { useTheme } from '@/hooks/useTheme';
import { NavigationOverlay } from './NavigationOverlay';

export interface MenuItemConfig {
  label: string;
  onPress?: () => void;
  icon?: React.ReactNode;
  color?: string;
  destructive?: boolean;
  disabled?: boolean;
  submenu?: MenuItemConfig[];
}

interface TopRightMenuProps {
  items: MenuItemConfig[];
  onClose?: () => void;
}

export const TopRightMenu: React.FC<TopRightMenuProps> = ({ items, onClose }) => {
  const { theme } = useTheme();
  const { t } = useTranslation();
  const menuButtonRef = useRef<React.ComponentRef<typeof TouchableOpacity>>(null);
  const navigation = useNavigation();
  const containerRef = useRef<ViewInstance>(null);
  const openRef = useRef(false);
  const afterDismiss = useRef<(() => void) | undefined>(undefined);
  const [visible, setVisible] = useState(false);
  const [position, setPosition] = useState<{ paddingTop: number; paddingEnd: number } | null>(null);
  const [submenuIndex, setSubmenuIndex] = useState<number | null>(null);
  const visibleItems = (submenuIndex === null ? undefined : items[submenuIndex]?.submenu) ?? items;

  const open = () => {
    openRef.current = true;
    setVisible(true);
  };

  const dismiss = useCallback(
    (item?: MenuItemConfig) => {
      if (!openRef.current) {
        return;
      }
      openRef.current = false;
      const finish = () => {
        item?.onPress?.();
        onClose?.();
      };
      setVisible(false);
      setSubmenuIndex(null);
      setPosition(null);
      if (item && Platform.OS === 'ios') {
        afterDismiss.current = finish;
      } else {
        finish();
      }
    },
    [onClose]
  );

  const close = useCallback(() => dismiss(), [dismiss]);
  const handleDismiss = () => {
    if (openRef.current) {
      // 同一宿主被其他浮层接管时，同步重置菜单状态。
      close();
      return;
    }
    const action = afterDismiss.current;
    afterDismiss.current = undefined;
    action?.();
  };

  useEffect(() => {
    if (!visible) {
      return;
    }
    const windowBlur =
      Platform.OS === 'android' ? AppState.addEventListener('blur', close) : undefined;
    const unsubscribeBlur = navigation.addListener('blur', close);
    const stateSubscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        close();
      }
    });
    return () => {
      windowBlur?.remove();
      unsubscribeBlur();
      stateSubscription.remove();
    };
  }, [visible, navigation, close]);

  const positionMenu = () => {
    const container = containerRef.current?.getBoundingClientRect();
    const button = menuButtonRef.current?.getBoundingClientRect();
    if (!container || !button) {
      return;
    }
    const endInset = I18nManager.isRTL
      ? button.left - container.left
      : container.right - button.right;
    setPosition({
      paddingTop: Math.max(0, button.bottom - container.top + 4),
      paddingEnd: Math.max(0, endInset + 12),
    });
  };

  const restoreFocus = () => {
    if (menuButtonRef.current && navigation.isFocused()) {
      AccessibilityInfo.sendAccessibilityEvent(menuButtonRef.current, 'focus');
    }
  };

  const selectItem = (item: MenuItemConfig, index: number) => {
    if (item.disabled) {
      return;
    }
    if (item.submenu) {
      setSubmenuIndex(index);
      return;
    }
    dismiss(item);
  };

  return (
    <>
      <TouchableOpacity
        ref={menuButtonRef}
        accessibilityRole="button"
        accessibilityLabel={t('common.moreOptions')}
        onPress={open}
        onLayout={visible ? positionMenu : undefined}
        style={styles.headerButton}
        hitSlop={{ top: 10, right: 10, bottom: 10, left: 10 }}
      >
        <MoreVertical color={theme.colors.text} width={24} height={24} />
      </TouchableOpacity>
      {visible && (
        <NavigationOverlay
          onRequestClose={close}
          onDismiss={handleDismiss}
          onRestoreAccessibilityFocus={restoreFocus}
        >
          <View ref={containerRef} onLayout={positionMenu} style={[styles.container, position]}>
            <Pressable
              style={StyleSheet.absoluteFill}
              accessibilityRole="button"
              accessibilityLabel={t('common.close')}
              onPress={close}
            />
            {position && (
              <ScrollView
                bounces={false}
                keyboardShouldPersistTaps="handled"
                style={[
                  styles.floatingMenu,
                  { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                ]}
              >
                {visibleItems.map((item, index) => (
                  <View key={item.label}>
                    <TouchableOpacity
                      style={styles.menuItem}
                      accessibilityRole="button"
                      accessibilityState={{ disabled: !!item.disabled }}
                      disabled={item.disabled}
                      onPress={() => selectItem(item, index)}
                    >
                      <Text
                        style={[
                          styles.menuItemText,
                          {
                            color: item.disabled
                              ? theme.colors.textTertiary
                              : item.color ||
                                (item.destructive ? theme.colors.error : theme.colors.text),
                          },
                        ]}
                      >
                        {item.label}
                      </Text>
                      {item.submenu && (
                        <ChevronRight color={theme.colors.textSecondary} width={16} height={16} />
                      )}
                      {item.icon && !item.disabled && !item.submenu && (
                        <View style={styles.menuItemIcon}>{item.icon}</View>
                      )}
                    </TouchableOpacity>
                    {index < visibleItems.length - 1 && (
                      <View
                        style={[styles.menuDivider, { backgroundColor: theme.colors.border }]}
                      />
                    )}
                  </View>
                ))}
              </ScrollView>
            )}
          </View>
        </NavigationOverlay>
      )}
    </>
  );
};

const styles = StyleSheet.create({
  headerButton: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  container: {
    flex: 1,
  },
  floatingMenu: {
    alignSelf: 'flex-end',
    maxWidth: '95%',
    flexGrow: 0,
    flexShrink: 1,
    borderRadius: 8,
    minWidth: 180,
    borderWidth: 1,
    overflow: 'hidden',
  },
  menuItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  menuItemText: {
    flexShrink: 1,
    fontSize: 15,
    fontWeight: '500',
  },
  menuItemIcon: {
    marginLeft: 8,
  },
  menuDivider: {
    height: StyleSheet.hairlineWidth,
  },
});
