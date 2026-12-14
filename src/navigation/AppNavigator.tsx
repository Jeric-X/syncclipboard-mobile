/**
 * App Navigation
 */

import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { NavigationContainer, DefaultTheme, DarkTheme } from '@react-navigation/native';
import {
  createNativeBottomTabNavigator,
  type NativeBottomTabIcon,
} from '@react-navigation/bottom-tabs/unstable';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { TabBarSafeArea, usesNativeTabs } from './TabBarSafeArea';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '@/hooks/useTheme';
import { useTranslation } from 'react-i18next';
import { HomeScreen } from '@/screens/HomeScreen';
import { HistoryScreen } from '@/screens/HistoryScreen';
import { SettingsScreen } from '@/screens/settings/SettingsScreen';
import { NetworkAutoSwitchScreen } from '@/screens/settings/NetworkAutoSwitchScreen';
import { ServerEditorScreen } from '@/screens/settings/ServerEditorScreen';
import { NetworkRuleEditorScreen } from '@/screens/settings/NetworkRuleEditorScreen';
import { CurrentNetworkScreen } from '@/screens/settings/CurrentNetworkScreen';
import type { SettingsStackParamList } from './types';

type Tabs = { Home: undefined; History: undefined; Settings: undefined };
const Tab = createBottomTabNavigator<Tabs>();
const tabIcons = { Home: 'home', History: 'time', Settings: 'settings' } as const;
const SettingsStack = createNativeStackNavigator<SettingsStackParamList>();

/** 原生标签栏接收图像资源，复用已有图标字体。 */
function useTabIcons() {
  const [icons, setIcons] = useState<Partial<Record<keyof Tabs, NativeBottomTabIcon>>>({});
  useEffect(() => {
    let active = true;
    async function loadIcon(
      name: (typeof tabIcons)[keyof Tabs]
    ): Promise<NativeBottomTabIcon | undefined> {
      const source = await Ionicons.getImageSource(name, 24, 'black');
      return source ? { type: 'image', source } : undefined;
    }
    Promise.all([loadIcon(tabIcons.Home), loadIcon(tabIcons.History), loadIcon(tabIcons.Settings)])
      .then(([Home, History, Settings]) => {
        if (active) {
          setIcons({ Home, History, Settings });
        }
      })
      .catch((error) => console.warn('加载导航图标失败', error));
    return () => {
      active = false;
    };
  }, []);
  return icons;
}

const SettingsStackNavigator = () => {
  const { t } = useTranslation();
  const { theme } = useTheme();
  return (
    <SettingsStack.Navigator
      screenOptions={({ route }) => ({
        headerTitleAlign: route.name === 'SettingsMain' ? undefined : 'center',
        headerBackButtonDisplayMode: 'minimal',
        headerShadowVisible: false,
        headerTintColor: theme.colors.text,
        contentStyle: { backgroundColor: theme.colors.background },
      })}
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
      <SettingsStack.Group
        screenLayout={({ children }) => <TabBarSafeArea>{children}</TabBarSafeArea>}
      >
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
      </SettingsStack.Group>
    </SettingsStack.Navigator>
  );
};

function NativeTabs() {
  const [NativeTab] = useState(() => createNativeBottomTabNavigator<Tabs>());
  const { theme } = useTheme();
  const { t } = useTranslation();
  const icons = useTabIcons();

  return (
    <NativeTab.Navigator
      screenLayout={({ children }) => (
        <View style={[styles.scene, { backgroundColor: theme.colors.background }]}>{children}</View>
      )}
      screenOptions={({ route }) => ({
        // 延续升级前的按需挂载，避免冷启动时提前查询历史记录。
        lazy: true,
        headerShown: true,
        headerShadowVisible: false,
        // 旧版 iOS 使用系统默认材质时，切换主题后要重新选中标签才会更新背景。
        tabBarBlurEffect: theme.isDark ? 'systemMaterialDark' : 'systemMaterialLight',
        headerTintColor: theme.colors.text,
        tabBarActiveTintColor: theme.colors.tabBarActive,
        tabBarInactiveTintColor: theme.colors.textSecondary,
        tabBarIcon: icons[route.name],
        overrideScrollViewContentInsetAdjustmentBehavior: false,
      })}
    >
      <NativeTab.Screen name="Home" component={HomeScreen} options={{ title: t('nav.home') }} />
      <NativeTab.Screen
        name="History"
        component={HistoryScreen}
        options={{ title: t('nav.history') }}
      />
      <NativeTab.Screen
        name="Settings"
        component={SettingsStackNavigator}
        options={{ title: t('nav.settings'), headerShown: false }}
      />
    </NativeTab.Navigator>
  );
}

function AndroidTabs() {
  const { theme } = useTheme();
  const { t } = useTranslation();

  return (
    <Tab.Navigator
      screenOptions={({ route }) => ({
        headerStyle: { backgroundColor: theme.colors.surface },
        headerShadowVisible: false,
        headerTintColor: theme.colors.text,
        headerTitleStyle: { fontWeight: 'bold' },
        tabBarStyle: {
          backgroundColor: theme.colors.tabBarBackground,
          borderTopColor: theme.colors.tabBarBorder,
          borderTopWidth: 1,
          elevation: 0,
          shadowOpacity: 0,
        },
        tabBarActiveTintColor: theme.colors.tabBarActive,
        tabBarInactiveTintColor: theme.colors.tabBarInactive,
        tabBarButton: (props) => <Pressable {...props} android_ripple={undefined} />,
        tabBarIcon: ({ color, size }) => (
          <Ionicons name={tabIcons[route.name]} size={size} color={color} />
        ),
      })}
    >
      <Tab.Screen name="Home" component={HomeScreen} options={{ title: t('nav.home') }} />
      <Tab.Screen name="History" component={HistoryScreen} options={{ title: t('nav.history') }} />
      <Tab.Screen
        name="Settings"
        component={SettingsStackNavigator}
        options={{ title: t('nav.settings'), headerShown: false }}
      />
    </Tab.Navigator>
  );
}

export const AppNavigator = () => {
  const { theme } = useTheme();
  const baseTheme = theme.isDark ? DarkTheme : DefaultTheme;
  const navigationTheme = {
    ...baseTheme,
    colors: {
      ...baseTheme.colors,
      primary: theme.colors.primary,
      background: theme.colors.background,
      card: theme.colors.surface,
      text: theme.colors.text,
      border: theme.colors.border,
    },
  };

  return (
    <NavigationContainer theme={navigationTheme}>
      {usesNativeTabs() ? <NativeTabs /> : <AndroidTabs />}
    </NavigationContainer>
  );
};

const styles = StyleSheet.create({ scene: { flex: 1 } });
