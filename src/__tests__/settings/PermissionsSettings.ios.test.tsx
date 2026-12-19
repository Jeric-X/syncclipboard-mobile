import { act, render, type RenderResult } from '@testing-library/react-native';
import { hostNodes } from '../helpers/renderer';
import { iosNotificationPermission } from 'native-util';
import { AppState, Linking, Platform } from 'react-native';
import { PermissionsSettings } from '@/screens/settings/PermissionsSettings.ios';

jest.mock('native-util', () => ({ iosNotificationPermission: jest.fn() }));
jest.mock('@/services/CurrentNetworkService', () => ({
  currentNetworkService: { getWifiPermissionState: async () => 'undetermined' },
}));
jest.mock('@/components/settings', () => ({
  SettingSwitch: 'SettingSwitch',
  SettingAction: 'SettingAction',
}));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const permission = jest.mocked(iosNotificationPermission);
const notificationSwitch = (root: RenderResult) =>
  hostNodes(root, 'SettingSwitch').find(
    (item) => item.props.label === 'settings.permissionNotification'
  )!;

beforeEach(() => {
  jest.clearAllMocks();
  permission.mockReset().mockResolvedValue('undetermined');
});

afterEach(() => {
  jest.restoreAllMocks();
});

it.each(['granted', 'denied'] as const)(
  '首次点击通知开关才申请权限，结果为 %s 后再点击进入系统设置',
  async (result) => {
    const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    const root = await render(<PermissionsSettings />);
    expect(permission.mock.calls).toEqual([[false]]);
    expect(notificationSwitch(root).props.value).toBe(false);
    permission.mockResolvedValue(result);
    await act(async () => notificationSwitch(root).props.onChange(true));
    expect(openSettings).not.toHaveBeenCalled();
    expect(notificationSwitch(root).props.value).toBe(result === 'granted');
    await act(async () => notificationSwitch(root).props.onChange(result !== 'granted'));
    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(permission.mock.calls).toEqual([[false], [true]]);
  }
);

it('从系统设置返回后刷新通知权限，不再次申请', async () => {
  const listen = jest.spyOn(AppState, 'addEventListener');
  permission.mockResolvedValue('denied');
  const root = await render(<PermissionsSettings />);
  expect(notificationSwitch(root).props.value).toBe(false);
  const onChange = listen.mock.calls.find(([name]) => name === 'change')![1];
  permission.mockResolvedValue('granted');
  await act(async () => onChange('active'));
  expect(notificationSwitch(root).props.value).toBe(true);
  expect(permission.mock.calls).toEqual([[false], [false]]);
});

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
