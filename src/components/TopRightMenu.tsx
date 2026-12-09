/**
 * Top Right Menu Component
 * 右上角菜单组件 - 用于首页和历史记录页面
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import { MoreVertical, ChevronRight } from 'react-native-feather';
import { useTheme } from '@/hooks/useTheme';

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
  const afterDismiss = useRef<(() => void) | undefined>(undefined);
  const [visible, setVisible] = useState(false);
  const [top, setTop] = useState(60);
  const [submenuIndex, setSubmenuIndex] = useState<number | null>(null);
  const visibleItems = (submenuIndex === null ? undefined : items[submenuIndex]?.submenu) ?? items;

  const open = () => {
    menuButtonRef.current?.measure((_x, _y, _width, height, _pageX, pageY) => {
      setTop(pageY + height + 4);
      setVisible(true);
    });
  };

  const close = useCallback(() => {
    setVisible(false);
    setSubmenuIndex(null);
    onClose?.();
  }, [onClose]);

  useEffect(() => {
    if (!visible) {
      return;
    }
    const stateSubscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        close();
      }
    });
    return () => stateSubscription.remove();
  }, [visible, close]);

  const handleDismiss = () => {
    const action = afterDismiss.current;
    afterDismiss.current = undefined;
    action?.();
  };

  const selectItem = (item: MenuItemConfig, index: number) => {
    if (item.disabled) {
      return;
    }
    if (item.submenu) {
      setSubmenuIndex(index);
      return;
    }
    if (Platform.OS === 'ios') {
      // iOS 系统选择器需要等菜单的原生视图控制器关闭后再呈现。
      afterDismiss.current = () => {
        item.onPress?.();
        onClose?.();
      };
      setVisible(false);
      setSubmenuIndex(null);
      return;
    }
    item.onPress?.();
    close();
  };

  return (
    <>
      <TouchableOpacity
        ref={menuButtonRef}
        accessibilityRole="button"
        accessibilityLabel={t('common.moreOptions')}
        onPress={open}
        style={styles.headerButton}
        hitSlop={{ top: 10, right: 10, bottom: 10, left: 10 }}
      >
        <MoreVertical color={theme.colors.text} width={24} height={24} />
      </TouchableOpacity>
      <Modal
        visible={visible}
        transparent
        animationType="none"
        onRequestClose={close}
        onDismiss={handleDismiss}
      >
        <View
          style={[styles.container, { paddingTop: top }]}
          accessibilityViewIsModal
          onAccessibilityEscape={close}
        >
          <Pressable
            style={StyleSheet.absoluteFill}
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}
            onPress={close}
          />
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
                  <View style={[styles.menuDivider, { backgroundColor: theme.colors.border }]} />
                )}
              </View>
            ))}
          </ScrollView>
        </View>
      </Modal>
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
    marginRight: 12,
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
