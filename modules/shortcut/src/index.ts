import { Platform, type RootTag } from 'react-native';
import { requireNativeModule, type EventSubscription } from 'expo-modules-core';

export interface ShortcutColors {
  primary: string;
  onPrimary: string;
}

export interface ShortcutModuleType {
  addListener(eventName: 'onTileLongPress', listener: () => void): EventSubscription;
  finishQuickAction(rootTag: RootTag): Promise<void>;
  requestPinDownloadShortcut(primary: string, onPrimary: string): Promise<boolean>;
  requestPinUploadShortcut(primary: string, onPrimary: string): Promise<boolean>;
  setDynamicShortcuts(primary: string, onPrimary: string): Promise<boolean>;
}

let nativeModule: ShortcutModuleType | null = null;

function getNativeModule(): ShortcutModuleType {
  if (nativeModule === null) {
    if (Platform.OS !== 'android') {
      throw new Error('ShortcutModule is only available on Android');
    }
    nativeModule = requireNativeModule<ShortcutModuleType>('ShortcutModule');
  }
  return nativeModule!;
}

export const isShortcutModuleAvailable = Platform.OS === 'android';

/** 主窗口已打开时接收 Android 快捷设置磁贴的长按事件。 */
export function addTileLongPressListener(listener: () => void): EventSubscription | null {
  if (Platform.OS !== 'android') {
    return null;
  }
  return getNativeModule().addListener('onTileLongPress', listener);
}

export async function requestPinDownloadShortcut({
  primary,
  onPrimary,
}: ShortcutColors): Promise<boolean> {
  if (Platform.OS !== 'android') {
    throw new Error('ShortcutModule is only available on Android');
  }
  return getNativeModule().requestPinDownloadShortcut(primary, onPrimary);
}

export async function requestPinUploadShortcut({
  primary,
  onPrimary,
}: ShortcutColors): Promise<boolean> {
  if (Platform.OS !== 'android') {
    throw new Error('ShortcutModule is only available on Android');
  }
  return getNativeModule().requestPinUploadShortcut(primary, onPrimary);
}

export async function setDynamicShortcuts({
  primary,
  onPrimary,
}: ShortcutColors): Promise<boolean> {
  if (Platform.OS !== 'android') {
    return false;
  }
  return getNativeModule().setDynamicShortcuts(primary, onPrimary);
}

/** 仅关闭指定 React 根视图所属的 Android 快捷操作窗口。 */
export async function finishQuickAction(rootTag: RootTag): Promise<void> {
  if (Platform.OS === 'android') {
    await getNativeModule().finishQuickAction(rootTag);
  }
}
