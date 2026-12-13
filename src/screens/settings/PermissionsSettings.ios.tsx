import { SettingAction, SettingSwitch } from '@/components/settings';
import { useTheme } from '@/hooks/useTheme';
import { currentNetworkService, type WifiPermissionState } from '@/services/CurrentNetworkService';
import React, { useEffect, useState } from 'react';
import { isWifiPermissionReadOnly, wifiPermissionHint } from './wifiPermission';
import { useTranslation } from 'react-i18next';
import { Alert, AppState, Linking, Platform, StyleSheet, View } from 'react-native';

/** 精确位置开关反映系统授权，跨 App 粘贴仍由系统设置管理。 */
export const PermissionsSettings = () => {
  const { t } = useTranslation();
  const { theme } = useTheme();
  const version = Number.parseFloat(String(Platform.Version));
  const settingsPath = version >= 18 ? 'pasteSettingsPath' : 'pasteSettingsLegacyPath';

  const [permission, setPermission] = useState<WifiPermissionState | null>(null);
  const [requesting, setRequesting] = useState(false);

  useEffect(() => {
    const refresh = async () => {
      try {
        setPermission(await currentNetworkService.getWifiPermissionState());
      } catch (error) {
        console.warn('[Settings] Wi-Fi permission check failed:', error);
        setPermission('unavailable');
      }
    };
    void refresh();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void refresh();
      }
    });
    return () => subscription.remove();
  }, []);

  const changePermission = async () => {
    try {
      if (permission !== 'undetermined') {
        await currentNetworkService.openSystemSettings();
        return;
      }
      setRequesting(true);
      const next = await currentNetworkService.requestWifiPermission();
      setPermission(next);
      if (next === 'granted') {
        // 授权弹窗只触发 inactive，立即刷新网络并通知自动选服。
        await currentNetworkService.getSnapshot(true).catch((error) => {
          console.warn('[Settings] Wi-Fi refresh failed:', error);
        });
      }
    } catch (error) {
      console.warn('[Settings] Wi-Fi permission request failed:', error);
      Alert.alert(t('common.operationFailed'));
    } finally {
      setRequesting(false);
    }
  };

  const hint = permission && wifiPermissionHint(permission);
  const disabled = requesting || isWifiPermissionReadOnly(permission);

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: theme.colors.surface, borderColor: theme.colors.divider },
      ]}
    >
      <SettingSwitch
        label={t('settings.permissionWifiLocation')}
        description={t(hint ?? 'settings.permissionWifiLocationDesc')}
        value={permission === 'granted'}
        disabled={disabled}
        onChange={changePermission}
        showBorder={version >= 16.1}
      />
      {version >= 16.1 && (
        <SettingAction
          label={t('settings.pasteSettingsTitle')}
          description={t(`settings.${settingsPath}`)}
          buttonText={t('nav.settings')}
          buttonStyle="secondary"
          onPress={() =>
            Linking.openSettings().catch(() => Alert.alert(t('common.operationFailed')))
          }
          showBorder={false}
        />
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    marginTop: 20,
    marginHorizontal: 16,
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 1,
  },
});
