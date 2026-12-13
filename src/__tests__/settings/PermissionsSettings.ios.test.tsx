import React from 'react';
// @ts-expect-error React Native 的 Jest 依赖提供 renderer，但未附带类型声明。
import TestRenderer, { act } from 'react-test-renderer';
import { AppState, Linking, Platform } from 'react-native';
import { PermissionsSettings } from '@/screens/settings/PermissionsSettings.ios';
import { currentNetworkService } from '@/services/CurrentNetworkService';

jest.mock('@/services/CurrentNetworkService', () => ({
  currentNetworkService: {
    getWifiPermissionState: jest.fn(async () => 'undetermined'),
    requestWifiPermission: jest.fn(async () => 'granted'),
    openSystemSettings: jest.fn(),
    getSnapshot: jest.fn(async () => ({})),
  },
}));
jest.mock('@/components/settings', () => ({
  SettingSwitch: 'SettingSwitch',
  SettingAction: 'SettingAction',
}));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it.each([
  ['16.1', 'pasteSettingsLegacyPath'],
  ['17.7.1', 'pasteSettingsLegacyPath'],
  ['18.0', 'pasteSettingsPath'],
  ['26.5', 'pasteSettingsPath'],
])('iOS %s 的粘贴设置只提供系统支持的操作', async (version, path) => {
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
    expect(actions[0].props.description).toBe(`settings.${path}`);
    await act(async () => actions[0].props.onPress());
    expect(openSettings).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root?.unmount());
    Object.defineProperty(Platform, 'Version', previousVersion);
    openSettings.mockRestore();
  }
});

it('iOS 15 只显示精确位置开关，点击才请求，返回前台后反映系统撤权', async () => {
  const version = Object.getOwnPropertyDescriptor(Platform, 'Version')!;
  const listener = jest.mocked(AppState.addEventListener).mockClear();
  let root: ReturnType<typeof TestRenderer.create>;
  try {
    Object.defineProperty(Platform, 'Version', { configurable: true, value: '15.1' });
    await act(async () => {
      root = TestRenderer.create(<PermissionsSettings />);
    });
    expect(root.root.findAllByType('SettingAction')).toHaveLength(0);
    const toggle = root.root.findByType('SettingSwitch');
    expect(toggle.props.value).toBe(false);
    expect(currentNetworkService.requestWifiPermission).not.toHaveBeenCalled();
    await act(async () => toggle.props.onChange(true));
    expect(toggle.props.value).toBe(true);
    expect(currentNetworkService.getSnapshot).toHaveBeenCalledWith(true);
    await act(async () => toggle.props.onChange(false));
    expect(currentNetworkService.openSystemSettings).toHaveBeenCalledTimes(1);
    expect(toggle.props.value).toBe(true);
    jest.mocked(currentNetworkService.getWifiPermissionState).mockResolvedValueOnce('blocked');
    await act(async () => listener.mock.calls[0][1]('active'));
    expect(toggle.props.value).toBe(false);
    await act(async () => toggle.props.onChange(true));
    expect(currentNetworkService.openSystemSettings).toHaveBeenCalledTimes(2);
    expect(currentNetworkService.requestWifiPermission).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root?.unmount());
    Object.defineProperty(Platform, 'Version', version);
  }
});

it.each([
  ['limited', 'wifiLocationLimited', false],
  ['disabled', 'wifiLocationDisabled', true],
  ['restricted', 'wifiLocationRestricted', true],
] as const)('定位状态 %s 时显示对应提示，不显示为已授权', async (state, hint, disabled) => {
  jest.mocked(currentNetworkService.getWifiPermissionState).mockResolvedValueOnce(state);
  let root: ReturnType<typeof TestRenderer.create>;
  try {
    await act(async () => {
      root = TestRenderer.create(<PermissionsSettings />);
    });
    const toggle = root.root.findByType('SettingSwitch');
    expect(toggle.props).toMatchObject({
      value: false,
      disabled,
      description: `networkAutoSwitch.${hint}`,
    });
  } finally {
    await act(async () => root?.unmount());
  }
});

it('授权被切后台打断后开关可重试', async () => {
  const request = jest.mocked(currentNetworkService.requestWifiPermission);
  request.mockResolvedValueOnce('undetermined');
  let root: ReturnType<typeof TestRenderer.create>;
  try {
    await act(async () => {
      root = TestRenderer.create(<PermissionsSettings />);
    });
    const toggle = root.root.findByType('SettingSwitch');
    await act(async () => toggle.props.onChange(true));
    expect(toggle.props).toMatchObject({ value: false, disabled: false });
    await act(async () => toggle.props.onChange(true));
    expect(toggle.props.value).toBe(true);
  } finally {
    await act(async () => root?.unmount());
  }
});
