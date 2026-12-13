import { Platform } from 'react-native';
import type { WifiPermissionState } from '@/services/CurrentNetworkService';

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
