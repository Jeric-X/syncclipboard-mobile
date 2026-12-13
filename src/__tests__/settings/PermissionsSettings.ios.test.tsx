import React from 'react';
// @ts-expect-error React Native 的 Jest 依赖提供 renderer，但未附带类型声明。
import TestRenderer, { act } from 'react-test-renderer';
import { Linking, Platform } from 'react-native';
import { PermissionsSettings } from '@/screens/settings/PermissionsSettings.ios';

jest.mock('@/services/CurrentNetworkService', () => ({
  currentNetworkService: { getWifiPermissionState: async () => 'undetermined' },
}));
jest.mock('@/components/settings', () => ({
  SettingSwitch: 'SettingSwitch',
  SettingAction: 'SettingAction',
}));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it.each(['16.1', '17.7.1', '18.0', '26.5'])('iOS %s 粘贴设置无描述', async (version) => {
  let root: ReturnType<typeof TestRenderer.create>;
  const previousVersion = Object.getOwnPropertyDescriptor(Platform, 'Version')!;
  const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
  try {
    Object.defineProperty(Platform, 'Version', { configurable: true, value: version });
    await act(async () => {
      root = TestRenderer.create(<PermissionsSettings />);
    });
    expect(openSettings).not.toHaveBeenCalled();
    const actions = root.root.findAllByType('SettingAction');
    expect(actions).toHaveLength(1);
    expect(actions[0].props.label).toBe('settings.pasteSettingsTitle');
    expect(actions[0].props.buttonText).toBe('nav.settings');
    expect(actions[0].props.description).toBeUndefined();
    await act(async () => actions[0].props.onPress());
    expect(openSettings).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root?.unmount());
    Object.defineProperty(Platform, 'Version', previousVersion);
    openSettings.mockRestore();
  }
});
