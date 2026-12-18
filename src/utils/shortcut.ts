import { Platform } from 'react-native';
import {
  requestPinDownloadShortcut,
  requestPinUploadShortcut,
  isShortcutModuleAvailable,
  type ShortcutColors,
} from 'shortcut';

export const shortcut = {
  addDownloadShortcut(colors: ShortcutColors): Promise<boolean> {
    if (Platform.OS !== 'android') {
      return Promise.reject(new Error('Home-screen shortcuts are only supported on Android'));
    }
    if (!isShortcutModuleAvailable) {
      return Promise.reject(new Error('ShortcutModule is not available'));
    }
    return requestPinDownloadShortcut(colors).catch((error) => {
      console.error('ShortcutModule addDownloadShortcut error:', error);
      throw error;
    });
  },

  addUploadShortcut(colors: ShortcutColors): Promise<boolean> {
    if (Platform.OS !== 'android') {
      return Promise.reject(new Error('Home-screen shortcuts are only supported on Android'));
    }
    if (!isShortcutModuleAvailable) {
      return Promise.reject(new Error('ShortcutModule is not available'));
    }
    return requestPinUploadShortcut(colors).catch((error) => {
      console.error('ShortcutModule addUploadShortcut error:', error);
      throw error;
    });
  },
};
