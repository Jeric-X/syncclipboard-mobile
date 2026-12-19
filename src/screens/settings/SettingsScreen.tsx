/**
 * 设置页面入口：负责路由分组、页面布局和消息提示。
 * 各模块自行管理设置状态、权限检查和操作弹窗。
 */
import { MessageToast } from '@/components';
import { SettingItem, SettingsSection } from '@/components/settings';
import { useMessageToast } from '@/hooks/useMessageToast';
import { useTheme } from '@/hooks/useTheme';
import type { SettingsDetailSection, SettingsStackParamList } from '@/navigation/types';
import { useSettingsStore } from '@/stores';
import { useIsFocused } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, ScrollView, StyleSheet } from 'react-native';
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

const menuSections: {
  section: SettingsDetailSection | 'networkAutoSwitch';
  isVisible?: () => boolean;
}[] = [
  { section: 'syncAndHistorySection' },
  { section: 'networkAutoSwitch' },
  { section: 'backgroundTasksSection', isVisible: () => Platform.OS === 'android' },
  { section: 'permissionsSection', isVisible: hasPermissionSettings },
  { section: 'storageSection' },
  { section: 'logsAndDebugSection' },
];

type Props = NativeStackScreenProps<SettingsStackParamList, 'SettingsMain' | 'SettingsDetail'>;

/** 根据路由挂载对应设置模块，避免后台页面执行无关模块的初始化。 */
export const SettingsScreen = ({ navigation, route }: Props) => {
  const visibleSections = menuSections.filter((item) => item.isVisible?.() ?? true);
  const detail = route.params && 'section' in route.params ? route.params.section : undefined;
  const section = visibleSections.find((item) => item.section === detail)?.section;
  const saved =
    route.params && 'serverSaved' in route.params ? route.params.serverSaved : undefined;
  const focused = useIsFocused();
  const isMainPage = route.name === 'SettingsMain';
  const { theme } = useTheme();
  const { t } = useTranslation();
  const { isLoaded, loadConfig } = useSettingsStore();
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
      right
      style={[styles.container, { backgroundColor: theme.colors.background }]}
      bottom={!!message}
    >
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        style={styles.container}
        contentContainerStyle={styles.content}
      >
        {isMainPage && (
          <>
            <ServerSettings
              showMessage={showMessage}
              onAdd={() => navigation.navigate('ServerEditor')}
              onEdit={(serverId) => navigation.navigate('ServerEditor', { serverId })}
            />
            <SettingsSection title={t('settings.generalSection')}>
              {visibleSections.map(({ section: target }) => (
                <SettingItem
                  key={target}
                  label={t(
                    target === 'networkAutoSwitch'
                      ? 'networkAutoSwitch.title'
                      : `settings.${target}`
                  )}
                  pressFeedback="highlight"
                  onPress={() =>
                    target === 'networkAutoSwitch'
                      ? navigation.navigate('NetworkAutoSwitch')
                      : navigation.navigate('SettingsDetail', { section: target })
                  }
                >
                  <ChevronRight color={theme.colors.textSecondary} width={20} height={20} />
                </SettingItem>
              ))}
            </SettingsSection>
            {Platform.OS === 'android' && <ShortcutSettings showMessage={showMessage} />}
            <AppearanceSettings
              showMessage={showMessage}
              onColorThemes={() => navigation.navigate('ColorThemes')}
              onWidgetStyle={() => navigation.navigate('WidgetStyle')}
            />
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
      </ScrollView>
      <MessageToast message={message} onMessageShown={handleMessageShown} />
    </TabBarSafeArea>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { paddingBottom: 24 },
});
