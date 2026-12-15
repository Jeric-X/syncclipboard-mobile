import { act, render, type RenderResult } from '@testing-library/react-native';
import { hostNodes } from '../helpers/renderer';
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
  let root!: RenderResult;
  const previousVersion = Object.getOwnPropertyDescriptor(Platform, 'Version')!;
  const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
  try {
    Object.defineProperty(Platform, 'Version', { configurable: true, value: version });
    root = await render(<PermissionsSettings />);
    expect(openSettings).not.toHaveBeenCalled();
    const actions = hostNodes(root, 'SettingAction');
    expect(actions).toHaveLength(1);
    expect(actions[0].props.label).toBe('settings.pasteSettingsTitle');
    expect(actions[0].props.buttonText).toBe('nav.settings');
    expect(actions[0].props.description).toBeUndefined();
    await act(async () => actions[0].props.onPress());
    expect(openSettings).toHaveBeenCalledTimes(1);
  } finally {
    await root?.unmount();
    Object.defineProperty(Platform, 'Version', previousVersion);
    openSettings.mockRestore();
  }
});
