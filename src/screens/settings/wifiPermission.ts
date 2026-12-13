import type { TFunction } from 'i18next';
import { Alert, Platform } from 'react-native';
import { currentNetworkService, type WifiPermissionState } from '@/services/CurrentNetworkService';

/** iOS 精确位置授权与系统定位总开关需要不同的设置指引。 */
export function wifiPermissionHint(permission: WifiPermissionState) {
  switch (permission) {
    case 'blocked':
      return Platform.OS === 'ios'
        ? 'networkAutoSwitch.wifiLocationBlocked'
        : 'networkAutoSwitch.wifiPermissionBlocked';
    case 'limited':
      return 'networkAutoSwitch.wifiLocationLimited';
    case 'restricted':
      return 'networkAutoSwitch.wifiLocationRestricted';
    case 'disabled':
      return 'networkAutoSwitch.wifiLocationDisabled';
    case 'unavailable':
      return 'networkAutoSwitch.ssidUnavailable';
    default:
      return null;
  }
}

export function isWifiPermissionReadOnly(permission: WifiPermissionState | null) {
  return (
    !permission ||
    permission === 'disabled' ||
    permission === 'restricted' ||
    permission === 'unavailable'
  );
}

export function needsWifiAppSettings(permission: WifiPermissionState | null) {
  return permission === 'blocked' || permission === 'limited';
}

export function showLocationServicesSettings(t: TFunction) {
  Alert.alert(t('settings.iosLocationServices'), t('settings.locationServicesHint'));
}

/** 只有 App 权限可在应用设置中修改，系统级限制提供操作指引。 */
export function wifiSettingsAction(permission: WifiPermissionState | null, t: TFunction) {
  if (needsWifiAppSettings(permission)) {
    return {
      label: t('networkAutoSwitch.openSettings'),
      onPress: () =>
        currentNetworkService
          .openSystemSettings()
          .catch(() => Alert.alert(t('common.operationFailed'))),
    };
  }
  if (permission === 'disabled') {
    return {
      label: t('networkAutoSwitch.locationSettingsGuide'),
      onPress: () => showLocationServicesSettings(t),
    };
  }
  if (permission === 'restricted') {
    return {
      label: t('networkAutoSwitch.locationRestrictionsGuide'),
      onPress: () =>
        Alert.alert(
          t('networkAutoSwitch.wifiLocationRestricted'),
          t('networkAutoSwitch.locationRestrictionsHelp')
        ),
    };
  }
  return null;
}
