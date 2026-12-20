/**
 * App Navigation
 */

import { useEffect, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import {
  NavigationContainer,
  DefaultTheme,
  DarkTheme,
  StackActions,
  useNavigationContainerRef,
} from '@react-navigation/native';
import { addTileLongPressListener } from 'shortcut';
import {
  createNativeBottomTabNavigator,
  type NativeBottomTabIcon,
  type NativeBottomTabNavigationOptions,
} from '@react-navigation/bottom-tabs/unstable';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SafeAreaView } from 'react-native-screens/experimental';
import { TabBarSafeArea } from './TabBarSafeArea';
import { useTheme } from '@/hooks/useTheme';
import { useTranslation } from 'react-i18next';
import { HomeScreen } from '@/screens/HomeScreen';
import { HistoryScreen } from '@/screens/HistoryScreen';
import { SettingsScreen } from '@/screens/settings/SettingsScreen';
import { NetworkAutoSwitchScreen } from '@/screens/settings/NetworkAutoSwitchScreen';
import { ServerEditorScreen } from '@/screens/settings/ServerEditorScreen';
import { NetworkRuleEditorScreen } from '@/screens/settings/NetworkRuleEditorScreen';
import { WidgetStyleScreen } from '@/screens/settings/WidgetStyleSetting';
import { ColorThemesScreen } from '@/screens/settings/ColorThemesScreen';
import { AccentPickerScreen } from '@/screens/settings/AccentPicker';
import { CurrentNetworkScreen } from '@/screens/settings/CurrentNetworkScreen';
import type { SettingsStackParamList } from './types';

type Tabs = { Home: undefined; History: undefined; Settings: undefined };
const iosTabIcons: Record<keyof Tabs, NativeBottomTabIcon> = {
  Home: { type: 'sfSymbol', name: 'house' },
  History: { type: 'sfSymbol', name: 'clock.arrow.circlepath' },
  Settings: { type: 'sfSymbol', name: 'gearshape' },
};
// Android 原生标签栏按选中状态给透明图标着色。
const androidTabIcons: Record<keyof Tabs, NativeBottomTabIcon> = {
  Home: { type: 'image', source: require('../../assets/tabs/home.png') },
  History: { type: 'image', source: require('../../assets/tabs/time.png') },
  Settings: { type: 'image', source: require('../../assets/tabs/settings.png') },
};
const SettingsStack = createNativeStackNavigator<SettingsStackParamList>();

/** iOS 26 起由系统处理滚动边缘，旧版用原生导航栏材质保证文字可读。 */
function scrollHeaderOptions(
  isDark: boolean
): Pick<NativeBottomTabNavigationOptions, 'headerTransparent' | 'headerBlurEffect'> {
  if (Platform.OS !== 'ios') {
    return {};
  }
  if (Number.parseInt(Platform.Version, 10) >= 26) {
    return { headerTransparent: true };
  }
  return {
    headerTransparent: true,
    headerBlurEffect: isDark ? 'systemMaterialDark' : 'systemMaterialLight',
  };
}

const SettingsStackNavigator = () => {
  const { t } = useTranslation();
  const { theme } = useTheme();
  return (
    <SettingsStack.Navigator
      screenOptions={({ route }) => ({
        ...scrollHeaderOptions(theme.isDark),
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
      <SettingsStack.Screen
        name="WidgetStyle"
        component={WidgetStyleScreen}
        options={{ title: t('settings.widgetStyle') }}
      />
      <SettingsStack.Group
        screenLayout={({ children, route }) => (
          // 滚动页由系统调整内容边距，只有服务器编辑页的固定操作栏需要整体避让。
          <TabBarSafeArea right bottom={route.name === 'ServerEditor'}>
            {children}
          </TabBarSafeArea>
        )}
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
          name="ColorThemes"
          component={ColorThemesScreen}
          options={{ title: t('settings.accent') }}
        />
        <SettingsStack.Screen
          name="CustomAccent"
          component={AccentPickerScreen}
          options={({ route }) => ({
            title: t(
              route.params.kind === 'edit' ? 'settings.templates.edit' : 'settings.templates.new'
            ),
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

  const isAndroid = Platform.OS === 'android';
  const platformOptions: NativeBottomTabNavigationOptions = isAndroid
    ? {
        headerStyle: { backgroundColor: theme.colors.surface },
        tabBarStyle: { backgroundColor: theme.colors.surface },
        tabBarActiveIndicatorEnabled: false,
        tabBarRippleColor: 'transparent',
        tabBarLabelVisibilityMode: 'labeled',
        tabBarLabelStyle: { fontSize: 10, fontWeight: '400' },
        tabBarIconSize: 24,
        tabBarInactiveTintColor: theme.colors.tabBarInactive,
      }
    : {
        // 旧版 iOS 使用系统默认材质时，切换主题后要重新选中标签才会更新背景。
        tabBarBlurEffect: theme.isDark ? 'systemMaterialDark' : 'systemMaterialLight',
        tabBarInactiveTintColor: theme.colors.textSecondary,
        overrideScrollViewContentInsetAdjustmentBehavior: false,
      };

  return (
    <NativeTab.Navigator
      screenLayout={({ children, route }) => {
        const color = route.name === 'Settings' ? theme.colors.background : theme.colors.surface;
        const sceneStyle = [styles.scene, { backgroundColor: color }];
        return isAndroid ? (
          <SafeAreaView edges={{ bottom: true }} style={sceneStyle}>
            {children}
            <View style={[styles.tabBarDivider, { backgroundColor: theme.colors.tabBarBorder }]} />
          </SafeAreaView>
        ) : (
          <View style={sceneStyle}>{children}</View>
        );
      }}
      screenOptions={({ route }) => ({
        ...platformOptions,
        // 原生切页先于 JS 渲染，预渲染未选中的页面以免首次切换闪白。
        lazy: false,
        headerShown: false,
        headerShadowVisible: false,
        headerTintColor: theme.colors.text,
        tabBarActiveTintColor: theme.colors.tabBarActive,
        tabBarIcon: isAndroid ? androidTabIcons[route.name] : iosTabIcons[route.name],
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
  const navigation = useNavigationContainerRef<Tabs>();
  useEffect(() => {
    // 冷启动默认显示首页。复用主窗口时只切换标签，保留设置页的编辑状态。
    const subscription = addTileLongPressListener(() => {
      if (navigation.isReady() && navigation.getCurrentRoute()?.name !== 'Home') {
        navigation.navigate('Home');
      }
    });
    return () => subscription?.remove();
  }, [navigation]);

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
    <NavigationContainer ref={navigation} theme={navigationTheme}>
      <NativeTabs />
    </NavigationContainer>
  );
};

const styles = StyleSheet.create({
  scene: { flex: 1 },
  tabBarDivider: { height: StyleSheet.hairlineWidth },
});
