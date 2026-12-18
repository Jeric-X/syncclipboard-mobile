import React from 'react';
import { Platform, Switch, type SwitchProps } from 'react-native';
import { useTheme } from '@/hooks/useTheme';

export type ThemedSwitchProps = SwitchProps;

/** 允许带横滑手势的页面提供能优先响应拖动的开关。 */
export const SettingsSwitchContext = React.createContext<React.ComponentType<SwitchProps>>(Switch);

/** 基础主题开关，不包含设置项的行布局。 */
export const ThemedSwitch: React.FC<ThemedSwitchProps> = ({ value = false, ...props }) => {
  const Control = React.useContext(SettingsSwitchContext);
  const { theme } = useTheme();
  const androidThumbColor = value ? theme.colors.surface : theme.colors.textTertiary;

  return (
    <Control
      {...props}
      value={value}
      trackColor={{ false: theme.colors.divider, true: theme.colors.controlAccent }}
      thumbColor={Platform.OS === 'android' ? androidThumbColor : undefined}
    />
  );
};
