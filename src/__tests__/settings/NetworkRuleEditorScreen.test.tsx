import React from 'react';
// @ts-expect-error React Native 的 Jest 依赖提供 renderer，但未附带类型声明。
import TestRenderer, { act } from 'react-test-renderer';
import { AppState, Platform } from 'react-native';
import { NetworkRuleEditorScreen } from '@/screens/settings/NetworkRuleEditorScreen';
import { currentNetworkService } from '@/services/CurrentNetworkService';

jest.mock('@/components', () => ({ ServerSelect: 'ServerSelect' }));
jest.mock('@/components/settings', () => ({ ThemedSwitch: 'ThemedSwitch' }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeAreaView' }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({}) }));
jest.mock('@/services/CurrentNetworkService', () => ({
  currentNetworkService: {
    requestWifiPermission: jest.fn(async () => 'granted'),
    getWifiPermissionState: jest.fn(async () => 'granted'),
    getSnapshot: jest.fn(async () => ({ ssid: 'Office' })),
    openSystemSettings: jest.fn(),
  },
}));

const originalOS = Platform.OS;
let root: ReturnType<typeof TestRenderer.create>;
beforeEach(async () => {
  Platform.OS = 'ios';
  jest.clearAllMocks();
  const props = {
    route: {},
    navigation: { addListener: jest.fn(), setOptions: jest.fn() },
  } as unknown as React.ComponentProps<typeof NetworkRuleEditorScreen>;
  await act(async () => {
    root = TestRenderer.create(<NetworkRuleEditorScreen {...props} />);
  });
  await act(async () =>
    root.root.findByProps({ testID: 'ssid-condition-switch' }).props.onValueChange(true)
  );
});
afterEach(async () => {
  await act(async () => root?.unmount());
  Platform.OS = originalOS;
});

const fill = () =>
  act(async () =>
    root.root.findByProps({ testID: 'network-rule-use-current-wifi' }).props.onPress()
  );
const names = () => root.root.findByProps({ testID: 'network-rule-ssids' }).props;

it('点击填入才申请权限，按刷新后的 SSID 追加并去重', async () => {
  expect(currentNetworkService.requestWifiPermission).not.toHaveBeenCalled();
  await act(async () => names().onChangeText('Home'));
  await fill();
  await fill();
  expect(currentNetworkService.requestWifiPermission).toHaveBeenCalled();
  expect(currentNetworkService.getSnapshot).toHaveBeenCalledWith(true);
  expect(names().value).toBe('Home\nOffice');
});

it.each([
  ['blocked', 'wifiLocationBlocked'],
  ['limited', 'wifiLocationLimited'],
  ['disabled', 'wifiLocationDisabled'],
  ['restricted', 'wifiLocationRestricted'],
] as const)('状态 %s 显示对应指引，保留手填值', async (state, hint) => {
  jest.mocked(currentNetworkService.requestWifiPermission).mockResolvedValueOnce(state);
  await act(async () => names().onChangeText('Home'));
  await fill();
  expect(currentNetworkService.getSnapshot).not.toHaveBeenCalled();
  expect(names().value).toBe('Home');
  expect(JSON.stringify(root.toJSON())).toContain(`networkAutoSwitch.${hint}`);
});

it('从设置返回时清除已失效的权限提示，保留手填名称且不再次申请', async () => {
  jest.mocked(currentNetworkService.requestWifiPermission).mockResolvedValueOnce('blocked');
  await act(async () => names().onChangeText('Home'));
  await fill();
  expect(JSON.stringify(root.toJSON())).toContain('networkAutoSwitch.wifiLocationBlocked');
  const listener = jest.mocked(AppState.addEventListener).mock.calls.at(-1);
  expect(listener?.[0]).toBe('change');
  await act(async () => listener?.[1]('active'));
  expect(JSON.stringify(root.toJSON())).not.toContain('networkAutoSwitch.wifiLocationBlocked');
  expect(currentNetworkService.requestWifiPermission).toHaveBeenCalledTimes(1);
  expect(names().value).toBe('Home');
});
