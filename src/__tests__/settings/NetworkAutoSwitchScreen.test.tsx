import { fireEvent, render } from '@testing-library/react-native';
import type React from 'react';
import { Alert, Platform } from 'react-native';
import { NetworkAutoSwitchScreen } from '@/screens/settings/NetworkAutoSwitchScreen';
import { DEFAULT_NETWORK_AUTO_SWITCH_CONFIG } from '@/types/networkAutoSwitch';
import { hostNode, hostNodes } from '../helpers/renderer';

jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeAreaView' }));
jest.mock('react-native-feather', () => ({
  ChevronRight: 'ChevronRight',
  Plus: 'Plus',
  ChevronUp: 'ChevronUp',
  ChevronDown: 'ChevronDown',
  Edit3: 'Edit3',
  Trash2: 'Trash2',
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('@/components', () => ({ ServerSelect: 'ServerSelect' }));
jest.mock('@/components/settings', () => ({
  SettingItem: 'SettingItem',
  SettingDropdown: 'SettingDropdown',
  SettingSwitch: 'SettingSwitch',
  ThemedSwitch: 'ThemedSwitch',
}));
const mockRequestPermission = jest.fn();
const mockUpdate = jest.fn();
jest.mock('@/utils/notificationPermission', () => ({
  requestNotificationPermission: () => mockRequestPermission(),
}));
jest.mock('@/services/NetworkAutoSwitchService', () => ({
  networkAutoSwitchService: { refresh: jest.fn() },
}));
jest.mock('@/hooks/useNetworkAutoSwitch', () => ({ useNetworkAutoSwitch: () => ({}) }));
jest.mock('@/stores/settingsStore', () => ({
  useSettingsStore: () => ({ config: mockConfig, updateNetworkAutoSwitch: mockUpdate }),
}));

const mockConfig = {
  servers: [] as { id: string }[],
  networkAutoSwitch: {
    ...DEFAULT_NETWORK_AUTO_SWITCH_CONFIG,
    rules: [
      {
        id: 'rule',
        name: 'Wi-Fi',
        targetServerId: 'server',
        enabled: true,
        networkTypes: ['wifi'],
        ssids: [],
        ipRanges: [],
      },
    ],
  },
};

it('无服务器时禁用残留规则的开关并提示先添加服务器，配置后可以切换和编辑规则', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const navigate = jest.fn();
  const props = { navigation: { navigate } } as unknown as React.ComponentProps<
    typeof NetworkAutoSwitchScreen
  >;
  const root = await render(<NetworkAutoSwitchScreen {...props} />);
  try {
    expect(hostNode(root, 'ThemedSwitch').props.disabled).toBe(true);
    await fireEvent.press(root.getByTestId('add-network-rule'));
    expect(alert).toHaveBeenCalledWith(
      'networkAutoSwitch.title',
      'networkAutoSwitch.needServer',
      expect.any(Array)
    );
    expect(navigate).not.toHaveBeenCalled();

    mockConfig.servers = [{ id: 'server' }];
    await root.rerender(<NetworkAutoSwitchScreen {...props} />);
    expect(hostNode(root, 'ThemedSwitch').props.disabled).toBe(false);
    await fireEvent.press(root.getByLabelText('common.edit'));
    expect(navigate).toHaveBeenCalledWith('NetworkRuleEditor', { ruleId: 'rule' });
    await fireEvent.press(root.getByTestId('add-network-rule'));
    expect(navigate).toHaveBeenCalledWith('NetworkRuleEditor');
    expect(alert).toHaveBeenCalledTimes(1);
  } finally {
    mockConfig.servers = [];
    alert.mockRestore();
    await root.unmount();
  }
});

it.each(['ios', 'android'] as const)('%s 切换通知选项与授权时机', async (platform) => {
  const originalOS = Platform.OS;
  const previousMode = mockConfig.networkAutoSwitch.notificationMode;
  Platform.OS = platform;
  mockConfig.networkAutoSwitch.notificationMode = 'toast';
  jest.clearAllMocks();
  const props = { navigation: { navigate: jest.fn() } } as unknown as React.ComponentProps<
    typeof NetworkAutoSwitchScreen
  >;
  try {
    const root = await render(<NetworkAutoSwitchScreen {...props} />);
    const dropdown = hostNodes(root, 'SettingDropdown').find(
      (item) => item.props.label === 'networkAutoSwitch.notify'
    )!;
    const modes = dropdown.props.options.map(({ value }: { value: string }) => value);
    expect(modes).toEqual(platform === 'ios' ? ['none', 'system'] : ['none', 'toast', 'system']);
    expect(dropdown.props.value).toBe(platform === 'ios' ? 'none' : 'toast');
    expect(mockUpdate).not.toHaveBeenCalled();
    await dropdown.props.onChange('none');
    expect(mockRequestPermission).not.toHaveBeenCalled();
    await dropdown.props.onChange('system');
    expect(mockRequestPermission).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenLastCalledWith({ notificationMode: 'system' });
    await root.unmount();
  } finally {
    Platform.OS = originalOS;
    mockConfig.networkAutoSwitch.notificationMode = previousMode;
  }
});
