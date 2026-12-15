/**
 * App Navigation
 */

import { useEffect, useState } from 'react';
import { PixelRatio, Platform, StyleSheet, View } from 'react-native';
import {
  NavigationContainer,
  DefaultTheme,
  DarkTheme,
  StackActions,
} from '@react-navigation/native';
import {
  createNativeBottomTabNavigator,
  type NativeBottomTabIcon,
  type NativeBottomTabNavigationOptions,
} from '@react-navigation/bottom-tabs/unstable';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SafeAreaView } from 'react-native-screens/experimental';
import { TabBarSafeArea } from './TabBarSafeArea';
import { Ionicons } from '@expo/vector-icons';
import { File, Paths } from 'expo-file-system';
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
      // Expo 每次渲染都会生成新的临时文件，按图标和屏幕密度复用同一份位图。
      const size = 24;
      const scale = PixelRatio.get();
      const cached = new File(Paths.cache, `tab-ionicons-${name}-${size}@${scale}x.png`);
      if (!cached.exists) {
        const source = await Ionicons.getImageSource(name, size, 'black');
        if (!source) {
          return undefined;
        }
        const rendered = new File(source.uri);
        if (cached.exists) {
          rendered.delete();
        } else {
          rendered.moveSync(cached);
        }
      }
      return { type: 'image', source: { uri: cached.uri, width: size, height: size, scale } };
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

  const isAndroid = Platform.OS === 'android';
  const platformOptions: NativeBottomTabNavigationOptions = isAndroid
    ? {
        headerStyle: { backgroundColor: theme.colors.surface },
        headerTitleStyle: { fontWeight: 'bold' },
        tabBarStyle: { backgroundColor: theme.colors.tabBarBackground },
        tabBarActiveIndicatorEnabled: false,
        tabBarRippleColor: 'transparent',
        tabBarLabelVisibilityMode: 'labeled',
        tabBarLabelStyle: { fontSize: 10, fontWeight: '400' },
        tabBarIconSize: 25,
        tabBarInactiveTintColor: theme.colors.tabBarInactive,
      }
    : {
        // 旧版 iOS 使用系统默认材质时，切换主题后要重新选中标签才会更新背景。
        tabBarBlurEffect: theme.isDark ? 'systemMaterialDark' : 'systemMaterialLight',
        tabBarInactiveTintColor: theme.colors.textSecondary,
        overrideScrollViewContentInsetAdjustmentBehavior: false,
      };

  const sceneStyle = [styles.scene, { backgroundColor: theme.colors.background }];
  return (
    <NativeTab.Navigator
      screenLayout={({ children }) =>
        isAndroid ? (
          <SafeAreaView edges={{ bottom: true }} style={sceneStyle}>
            {children}
          </SafeAreaView>
        ) : (
          <View style={sceneStyle}>{children}</View>
        )
      }
      screenOptions={({ route }) => ({
        ...platformOptions,
        // 延续升级前的按需挂载，避免冷启动时提前查询历史记录。
        lazy: true,
        headerShown: true,
        headerShadowVisible: false,
        headerTintColor: theme.colors.text,
        tabBarActiveTintColor: theme.colors.tabBarActive,
        tabBarIcon: icons[route.name],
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
        options={{
          title: t('nav.settings'),
          headerShown: false,
          tabBarRepeatedPressBehavior: isAndroid
            ? { popToTop: false, scrollToTop: false }
            : undefined,
        }}
        listeners={({ navigation }) => ({
          tabPress: () => {
            if (!isAndroid || !navigation.isFocused()) {
              return;
            }
            // Android 原生返回会逐页关闭，草稿拦截时中间页已丢失。整栈返回只需确认一次。
            const tabs = navigation.getState();
            const stack = tabs.routes[tabs.index].state;
            if (stack?.key && stack.index) {
              navigation.dispatch({ ...StackActions.popToTop(), target: stack.key });
            }
          },
        })}
      />
    </NativeTab.Navigator>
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
      <NativeTabs />
    </NavigationContainer>
  );
};

const styles = StyleSheet.create({ scene: { flex: 1 } });
