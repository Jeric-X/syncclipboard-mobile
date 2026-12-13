/**
 * 设置页面入口：负责路由分组、页面布局和消息提示。
 * 各模块自行管理设置状态、权限检查和操作弹窗。
 */
import { MessageToast } from '@/components';
import { SettingItem, SettingsSection, ThemedSwitch } from '@/components/settings';
import { useMessageToast } from '@/hooks/useMessageToast';
import { useNetworkAutoSwitch } from '@/hooks/useNetworkAutoSwitch';
import { useTheme } from '@/hooks/useTheme';
import type { SettingsDetailSection, SettingsStackParamList } from '@/navigation/types';
import { networkAutoSwitchService } from '@/services/NetworkAutoSwitchService';
import { useSettingsStore } from '@/stores';
import { useIsFocused } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { ChevronRight } from 'react-native-feather';
import { TabBarSafeArea } from '@/navigation/TabBarSafeArea';
import { AboutSettings } from './AboutSettings';
import { AppearanceSettings } from './AppearanceSettings';
import { BackgroundSettings } from './BackgroundSettings';
import { LogsAndDebugSettings } from './LogsAndDebugSettings';
import { PermissionsSettings } from './PermissionsSettings';
import { ServerSettings } from './ServerSettings';
import { ShortcutSettings } from './ShortcutSettings';
import { StorageSettings } from './StorageSettings';
import { SyncAndHistorySettings } from './SyncAndHistorySettings';

function hasPermissionSettings(): boolean {
  return Platform.OS === 'ios' || Platform.OS === 'android';
}

const detailSections: { section: SettingsDetailSection; isVisible?: () => boolean }[] = [
  { section: 'syncAndHistorySection' },
  { section: 'backgroundTasksSection', isVisible: () => Platform.OS === 'android' },
  { section: 'permissionsSection', isVisible: hasPermissionSettings },
  { section: 'storageSection' },
  { section: 'logsAndDebugSection' },
];

type Props = NativeStackScreenProps<SettingsStackParamList, 'SettingsMain' | 'SettingsDetail'>;

/** 根据路由挂载对应设置模块，避免后台页面执行无关模块的初始化。 */
export const SettingsScreen = ({ navigation, route }: Props) => {
  const visibleSections = detailSections.filter((item) => item.isVisible?.() ?? true);
  const detail = route.params && 'section' in route.params ? route.params.section : undefined;
  const section = visibleSections.find((item) => item.section === detail)?.section;
  const saved =
    route.params && 'serverSaved' in route.params ? route.params.serverSaved : undefined;
  const focused = useIsFocused();
  const isMainPage = route.name === 'SettingsMain';
  const { theme } = useTheme();
  const { t } = useTranslation();
  const { config, isLoaded, loadConfig } = useSettingsStore();
  const { message, showMessage, handleMessageShown } = useMessageToast();

  useEffect(() => {
    if (!isLoaded) void loadConfig();
  }, [isLoaded, loadConfig]);

  useEffect(() => {
    if (focused && saved) {
      showMessage(
        t(saved === 'added' ? 'settings.serverAdded' : 'settings.serverUpdated'),
        'success'
      );
      navigation.setParams({ serverSaved: undefined });
    }
  }, [focused, navigation, saved, showMessage, t]);

  return (
    <TabBarSafeArea
      style={[styles.container, { backgroundColor: theme.colors.background }]}
      bottom={!!message}
    >
      <ScrollView style={styles.container} contentContainerStyle={styles.content}>
        {isMainPage && (
          <>
            <ServerSettings
              showMessage={showMessage}
              onAdd={() => navigation.navigate('ServerEditor')}
              onEdit={(serverId) => navigation.navigate('ServerEditor', { serverId })}
            />
            <SettingsSection title={t('settings.generalSection')}>
              {!!config?.servers.length && (
                <NetworkAutoSwitchItem onPress={() => navigation.navigate('NetworkAutoSwitch')} />
              )}
              {visibleSections.map((item) => (
                <SettingItem
                  key={item.section}
                  label={t(`settings.${item.section}`)}
                  pressFeedback="highlight"
                  onPress={() => navigation.navigate('SettingsDetail', { section: item.section })}
                >
                  <ChevronRight color={theme.colors.textSecondary} width={20} height={20} />
                </SettingItem>
              ))}
            </SettingsSection>
            <ShortcutSettings showMessage={showMessage} />
            <AppearanceSettings showMessage={showMessage} />
            <AboutSettings showMessage={showMessage} />
          </>
        )}
        {section === 'syncAndHistorySection' && (
          <SyncAndHistorySettings showMessage={showMessage} />
        )}
        {section === 'backgroundTasksSection' && <BackgroundSettings showMessage={showMessage} />}
        {section === 'permissionsSection' && <PermissionsSettings />}
        {section === 'storageSection' && <StorageSettings showMessage={showMessage} />}
        {section === 'logsAndDebugSection' && <LogsAndDebugSettings showMessage={showMessage} />}
        <TabBarSafeArea bottom={!message} style={styles.bottomPadding} />
      </ScrollView>
      <MessageToast message={message} onMessageShown={handleMessageShown} />
    </TabBarSafeArea>
  );
};

/** 一级设置菜单中的自动切换入口。 */
function NetworkAutoSwitchItem({ onPress }: { onPress: () => void }) {
  const { theme } = useTheme();
  const { t } = useTranslation();
  const { config, updateNetworkAutoSwitch } = useSettingsStore();
  const autoSwitchRuntime = useNetworkAutoSwitch();
  const handleNetworkAutoSwitchToggle = (enabled: boolean) => {
    if (enabled && !config?.servers.length) {
      Alert.alert(t('networkAutoSwitch.title'), t('networkAutoSwitch.needServer'), [
        { text: t('common.confirm') },
      ]);
      return;
    }
    void updateNetworkAutoSwitch({ enabled });
  };
  return (
    <SettingItem
      label={t('networkAutoSwitch.title')}
      descriptionLink={
        config?.networkAutoSwitch.enabled && autoSwitchRuntime.manualOverride
          ? {
              text: t('networkAutoSwitch.restoreAuto'),
              onPress: () => void networkAutoSwitchService.clearManualOverride(),
            }
          : undefined
      }
      pressFeedback="highlight"
      onPress={onPress}
    >
      <View style={styles.autoSwitchControls}>
        <ThemedSwitch
          testID="settings-network-auto-switch"
          value={config?.networkAutoSwitch.enabled ?? false}
          onValueChange={handleNetworkAutoSwitchToggle}
        />
        <ChevronRight color={theme.colors.textSecondary} width={20} height={20} />
      </View>
    </SettingItem>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { paddingBottom: 24 },
  bottomPadding: { flex: 0 },
  autoSwitchControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
});
