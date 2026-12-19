import React from 'react';
import { Platform, Switch, type SwitchProps } from 'react-native';
import { useTheme } from '@/hooks/useTheme';

export type ThemedSwitchProps = SwitchProps;

/** 基础主题开关，不包含设置项的行布局。 */
export const ThemedSwitch: React.FC<ThemedSwitchProps> = ({ value = false, ...props }) => {
  const { theme } = useTheme();
  const androidThumbColor = value ? theme.colors.surface : theme.colors.textTertiary;

  return (
    <Switch
      {...props}
      value={value}
      trackColor={{ false: theme.colors.divider, true: theme.colors.controlAccent }}
      thumbColor={Platform.OS === 'android' ? androidThumbColor : undefined}
    />
  );
};
