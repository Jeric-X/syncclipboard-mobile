/**
 * App Navigation
 */

import React from 'react';
import { Animated, Platform } from 'react-native';
import { NavigationContainer, DefaultTheme, DarkTheme } from '@react-navigation/native';
import {
  BottomTabBar,
  createBottomTabNavigator,
  type BottomTabBarProps,
} from '@react-navigation/bottom-tabs';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '@/hooks/useTheme';
import { useTranslation } from 'react-i18next';
import { HomeScreen } from '@/screens/HomeScreen';
import { HistoryScreen } from '@/screens/HistoryScreen';
import { SettingsScreen } from '@/screens/settings/SettingsScreen';
import { createStackNavigator, type StackCardStyleInterpolator } from '@react-navigation/stack';
import { NetworkAutoSwitchScreen } from '@/screens/settings/NetworkAutoSwitchScreen';
import { ServerEditorScreen } from '@/screens/settings/ServerEditorScreen';
import { NetworkRuleEditorScreen } from '@/screens/settings/NetworkRuleEditorScreen';
import { CurrentNetworkScreen } from '@/screens/settings/CurrentNetworkScreen';
import type { SettingsStackParamList } from './types';

const Tab = createBottomTabNavigator();
const SettingsStack = createStackNavigator<SettingsStackParamList>();

function renderIOSTabBar({ insets, ...props }: BottomTabBarProps) {
  return <BottomTabBar {...props} insets={{ ...insets, bottom: Math.min(insets.bottom, 20) }} />;
}

/** 仅做水平位移，页面和遮罩透明度始终保持不变。 */
const forHorizontalSlide: StackCardStyleInterpolator = ({ current, inverted, layouts }) => ({
  cardStyle: {
    transform: [
      {
        translateX: Animated.multiply(
          current.progress.interpolate({
            inputRange: [0, 1],
            outputRange: [layouts.screen.width, 0],
            extrapolate: 'clamp',
          }),
          inverted
        ),
      },
    ],
  },
});

const SettingsStackNavigator = () => {
  const { t } = useTranslation();
  const { theme } = useTheme();
  return (
    <SettingsStack.Navigator
      screenOptions={{
        headerStyle: { backgroundColor: theme.colors.surface },
        headerShadowVisible: false,
        headerTintColor: theme.colors.text,
        cardStyle: { backgroundColor: theme.colors.background },
        cardStyleInterpolator: forHorizontalSlide,
        cardOverlayEnabled: false,
        headerMode: 'screen',
        gestureDirection: 'horizontal',
      }}
    >
      <SettingsStack.Screen
        name="SettingsMain"
        component={SettingsScreen}
        options={{ title: t('nav.settings') }}
      />
      <SettingsStack.Screen
        name="SettingsDetail"
        component={SettingsScreen}
        options={({ route }) => ({ title: t(`settings.${route.params.section}`) })}
      />
      <SettingsStack.Screen
        name="NetworkAutoSwitch"
        component={NetworkAutoSwitchScreen}
        options={{ title: t('networkAutoSwitch.title') }}
      />
      <SettingsStack.Screen
        name="NetworkRuleEditor"
        component={NetworkRuleEditorScreen}
        options={{ title: t('networkAutoSwitch.ruleEditorTitle') }}
      />
      <SettingsStack.Screen
        name="ServerEditor"
        component={ServerEditorScreen}
        options={({ route }) => ({
          title: t(route.params ? 'server.editTitle' : 'server.addTitle'),
        })}
      />
      <SettingsStack.Screen
        name="CurrentNetwork"
        component={CurrentNetworkScreen}
        options={{ title: t('networkAutoSwitch.currentNetwork') }}
      />
    </SettingsStack.Navigator>
  );
};

export const AppNavigator = () => {
  const { theme } = useTheme();
  const { t } = useTranslation();

  // 创建适应主题的导航主题
  const navigationTheme = theme.isDark
    ? {
        ...DarkTheme,
        colors: {
          ...DarkTheme.colors,
          primary: theme.colors.primary,
          background: theme.colors.background,
          card: theme.colors.surface,
          text: theme.colors.text,
          border: theme.colors.border,
        },
      }
    : {
        ...DefaultTheme,
        colors: {
          ...DefaultTheme.colors,
          primary: theme.colors.primary,
          background: theme.colors.background,
          card: theme.colors.surface,
          text: theme.colors.text,
          border: theme.colors.border,
        },
      };

  return (
    <NavigationContainer theme={navigationTheme}>
      <Tab.Navigator
        tabBar={Platform.OS === 'ios' ? renderIOSTabBar : undefined}
        screenOptions={({ route }) => ({
          headerStyle: {
            backgroundColor: theme.colors.surface,
            elevation: 0,
            shadowOpacity: 0,
            borderBottomWidth: 0,
          },
          headerTintColor: theme.colors.text,
          headerTitleStyle: {
            fontWeight: 'bold',
          },
          tabBarStyle: {
            backgroundColor: theme.colors.tabBarBackground,
            borderTopColor: theme.colors.tabBarBorder,
            borderTopWidth: 1,
            elevation: 0,
            shadowOpacity: 0,
          },
          tabBarActiveTintColor: theme.colors.tabBarActive,
          tabBarInactiveTintColor: theme.colors.tabBarInactive,
          tabBarIcon: ({ color, size }) => {
            let iconName = 'home';
            if (route.name === 'History') {
              iconName = 'time';
            } else if (route.name === 'Settings') {
              iconName = 'settings';
            }
            return (
              <Ionicons
                name={iconName as keyof typeof Ionicons.glyphMap}
                size={size}
                color={color}
              />
            );
          },
        })}
      >
        <Tab.Screen name="Home" component={HomeScreen} options={{ title: t('nav.home') }} />
        <Tab.Screen
          name="History"
          component={HistoryScreen}
          options={{ title: t('nav.history') }}
        />
        <Tab.Screen
          name="Settings"
          component={SettingsStackNavigator}
          options={{ title: t('nav.settings'), headerShown: false }}
        />
      </Tab.Navigator>
    </NavigationContainer>
  );
};
