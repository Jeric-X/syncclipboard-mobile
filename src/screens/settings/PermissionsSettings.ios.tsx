import { SettingAction, SettingSwitch } from '@/components/settings';
import { useTheme } from '@/hooks/useTheme';
import { currentNetworkService, type WifiPermissionState } from '@/services/CurrentNetworkService';
import { iosNotificationPermission, type IosNotificationPermission } from 'native-util';
import { useEffect, useState } from 'react';
import { isWifiPermissionReadOnly, showLocationServicesSettings } from './wifiPermission';
import { useTranslation } from 'react-i18next';
import { Alert, AppState, Linking, Platform, StyleSheet, View } from 'react-native';

/** 通知和精确位置开关反映系统授权，跨 App 粘贴仍由系统设置管理。 */
export const PermissionsSettings = () => {
  const { t } = useTranslation();
  const { theme } = useTheme();
  const version = Number.parseFloat(String(Platform.Version));

  const [notification, setNotification] = useState<IosNotificationPermission | null>(null);
  const [requestingNotification, setRequestingNotification] = useState(false);
  const [permission, setPermission] = useState<WifiPermissionState | null>(null);
  const [requesting, setRequesting] = useState(false);

  useEffect(() => {
    const refresh = () => {
      void iosNotificationPermission(false)
        .then(setNotification)
        .catch((error) => {
          console.warn('[Settings] Notification permission check failed:', error);
          setNotification(null);
        });
      void refreshLocation();
    };
    const refreshLocation = async () => {
      try {
        setPermission(await currentNetworkService.getWifiPermissionState());
      } catch (error) {
        console.warn('[Settings] Wi-Fi permission check failed:', error);
        setPermission('unavailable');
      }
    };
    refresh();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        refresh();
      }
    });
    return () => subscription.remove();
  }, []);

  const changeNotificationPermission = async () => {
    try {
      if (notification !== 'undetermined') {
        await Linking.openSettings();
        return;
      }
      setRequestingNotification(true);
      setNotification(await iosNotificationPermission(true));
    } catch (error) {
      console.warn('[Settings] Notification permission change failed:', error);
      Alert.alert(t('common.operationFailed'));
    } finally {
      setRequestingNotification(false);
    }
  };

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

  const disabled = requesting || isWifiPermissionReadOnly(permission);
  // 原生先检查系统定位服务，只有总开关开启后才返回 App 授权状态。
  const locationKnown = permission !== null && permission !== 'unavailable';

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: theme.colors.surface, borderColor: theme.colors.divider },
      ]}
    >
      <SettingSwitch
        label={t('settings.permissionNotification')}
        value={notification === 'granted'}
        disabled={notification === null || requestingNotification}
        onChange={changeNotificationPermission}
      />
      <SettingSwitch
        label={t('settings.permissionWifiLocation')}
        description={t('settings.permissionWifiLocationDesc')}
        value={permission === 'granted'}
        disabled={disabled}
        onChange={changePermission}
      />
      <SettingSwitch
        label={t('settings.iosLocationServices')}
        description={t('settings.iosLocationServicesDesc')}
        value={locationKnown && permission !== 'disabled'}
        disabled={!locationKnown}
        onChange={() => showLocationServicesSettings(t)}
        showBorder={version >= 16.1}
      />
      {version >= 16.1 && (
        <SettingAction
          label={t('settings.pasteSettingsTitle')}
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
