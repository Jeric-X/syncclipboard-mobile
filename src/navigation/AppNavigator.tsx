/**
 * App Navigation
 */

import { useRef, useState } from 'react';
import { I18nManager, Platform, StyleSheet, View } from 'react-native';
import {
  NavigationContainer,
  DefaultTheme,
  DarkTheme,
  StackActions,
  TabActions,
  useNavigation,
} from '@react-navigation/native';
import {
  createNativeBottomTabNavigator,
  type NativeBottomTabIcon,
  type NativeBottomTabNavigationOptions,
} from '@react-navigation/bottom-tabs/unstable';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import {
  GestureDetector,
  Switch as GestureSwitch,
  usePanGesture,
} from 'react-native-gesture-handler';
import { SafeAreaView } from 'react-native-screens/experimental';
import { SettingsSwitchContext } from '@/components/settings/ThemedSwitch';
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

/** 只在首页和设置根页接收朝历史页的横滑，子页保留原生返回手势。 */
function SwipeToHistory({
  from,
  children,
}: React.PropsWithChildren<{ from: 'Home' | 'Settings' }>) {
  const navigation = useNavigation();
  const start = useRef<{ absoluteX: number; absoluteY: number } | null>(null);
  const direction = (from === 'Home' ? -1 : 1) * (I18nManager.isRTL ? -1 : 1);
  const pan = usePanGesture({
    runOnJS: true,
    maxPointers: 1,
    activeOffsetX: direction * 10,
    failOffsetY: [-10, 10],
    onTouchesDown: ({ allTouches }) => {
      start.current = allTouches.length === 1 ? allTouches[0] : null;
    },
    onDeactivate: ({ canceled, absoluteX, absoluteY }) => {
      if (canceled || !start.current) {
        return;
      }
      // 原生 Pan 激活时会重置 translation，和历史分类一样从落指位置计算。
      const distance = direction * (absoluteX - start.current.absoluteX);
      const vertical = Math.abs(absoluteY - start.current.absoluteY);
      if (distance < 40 || distance <= vertical * 1.25) {
        return;
      }
      if (navigation.isFocused()) {
        navigation.dispatch(TabActions.jumpTo('History'));
      }
    },
  });

  return (
    <GestureDetector gesture={pan}>
      <View style={styles.scene} collapsable={false}>
        {children}
      </View>
    </GestureDetector>
  );
}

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
        layout={({ children }) => (
          <SwipeToHistory from="Settings">
            <SettingsSwitchContext.Provider value={GestureSwitch}>
              {children}
            </SettingsSwitchContext.Provider>
          </SwipeToHistory>
        )}
        component={SettingsScreen}
        options={{ title: t('nav.settings') }}
      />
      <SettingsStack.Screen
        name="SettingsDetail"
        component={SettingsScreen}
        options={({ route }) => ({ title: t(`settings.${route.params.section}`) })}
      />
      <SettingsStack.Group
        screenLayout={({ children }) => <TabBarSafeArea right>{children}</TabBarSafeArea>}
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
          name="WidgetStyle"
          component={WidgetStyleScreen}
          options={{ title: t('settings.widgetStyle') }}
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
        tabBarStyle: { backgroundColor: theme.colors.tabBarBackground },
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
        const color = route.name === 'History' ? theme.colors.surface : theme.colors.background;
        const sceneStyle = [styles.scene, { backgroundColor: color }];
        const content =
          route.name === 'Home' ? (
            <SwipeToHistory from="Home">{children}</SwipeToHistory>
          ) : (
            children
          );
        return isAndroid ? (
          <SafeAreaView edges={{ bottom: true }} style={sceneStyle}>
            {content}
          </SafeAreaView>
        ) : (
          <View style={sceneStyle}>{content}</View>
        );
      }}
      screenOptions={({ route }) => ({
        ...platformOptions,
        // 原生切页先于 JS 渲染，预渲染未选中的页面以免首次切换闪白。
        lazy: false,
        headerShown: true,
        headerShadowVisible: false,
        headerTintColor: theme.colors.text,
        tabBarActiveTintColor: theme.colors.tabBarActive,
        tabBarIcon: isAndroid ? androidTabIcons[route.name] : iosTabIcons[route.name],
      })}
    >
      <NativeTab.Screen
        name="Home"
        component={HomeScreen}
        options={{ title: t('nav.home'), ...scrollHeaderOptions(theme.isDark) }}
      />
      <NativeTab.Screen
        name="History"
        component={HistoryScreen}
        options={{
          title: t('nav.history'),
          headerShown: false,
          tabBarStyle: isAndroid ? { backgroundColor: theme.colors.surface } : undefined,
        }}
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
