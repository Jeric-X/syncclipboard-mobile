import { act, fireEvent, render, type RenderResult } from '@testing-library/react-native';
import { hostNode, hostNodes } from '../helpers/renderer';
import React from 'react';
import { Platform } from 'react-native';
import { SettingsScreen } from '@/screens/settings/SettingsScreen';
import type { SettingsDetailSection } from '@/navigation/types';

let mockFocused = true;
jest.mock('@react-navigation/native', () => ({ useIsFocused: () => mockFocused }));
jest.mock('@/components', () => ({ MessageToast: 'MessageToast' }));
jest.mock('@/components/settings', () => ({
  SettingItem: 'SettingItem',
  SettingsSection: 'SettingsSection',
  ThemedSwitch: 'ThemedSwitch',
}));
jest.mock('react-native-screens/experimental', () => ({ SafeAreaView: 'SafeAreaView' }));
jest.mock('react-native-feather', () => ({ ChevronRight: 'ChevronRight' }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('@/stores', () => ({
  useSettingsStore: () => ({ isLoaded: true, loadConfig: jest.fn(), config: mockConfig }),
}));
jest.mock('@/services/NetworkAutoSwitchService', () => ({ networkAutoSwitchService: {} }));
jest.mock('@/hooks/useNetworkAutoSwitch', () => ({
  useNetworkAutoSwitch: () => ({ manualOverride: true }),
}));
jest.mock('@/screens/settings/ServerSettings', () => ({ ServerSettings: 'ServerSettings' }));
jest.mock('@/screens/settings/SyncAndHistorySettings', () => ({
  SyncAndHistorySettings: 'SyncAndHistorySettings',
}));
jest.mock('@/screens/settings/BackgroundSettings', () => ({
  BackgroundSettings: 'BackgroundSettings',
}));
jest.mock('@/screens/settings/PermissionsSettings', () => ({
  PermissionsSettings: 'PermissionsSettings',
}));
jest.mock('@/screens/settings/StorageSettings', () => ({ StorageSettings: 'StorageSettings' }));
jest.mock('@/screens/settings/LogsAndDebugSettings', () => ({
  LogsAndDebugSettings: 'LogsAndDebugSettings',
}));
jest.mock('@/screens/settings/ShortcutSettings', () => ({ ShortcutSettings: 'ShortcutSettings' }));
jest.mock('@/screens/settings/AppearanceSettings', () => ({
  AppearanceSettings: 'AppearanceSettings',
}));
jest.mock('@/screens/settings/AboutSettings', () => ({ AboutSettings: 'AboutSettings' }));

let mockConfig: { servers: { id: string }[]; networkAutoSwitch: { enabled: boolean } } | undefined;

const details: [SettingsDetailSection, string][] = [
  ['syncAndHistorySection', 'SyncAndHistorySettings'],
  ['backgroundTasksSection', 'BackgroundSettings'],
  ['permissionsSection', 'PermissionsSettings'],
  ['storageSection', 'StorageSettings'],
  ['logsAndDebugSection', 'LogsAndDebugSettings'],
];
const mainModules = ['ServerSettings', 'ShortcutSettings', 'AppearanceSettings', 'AboutSettings'];
let previousPlatform: typeof Platform.OS;
let root: RenderResult;
const navigate = jest.fn();

function screen(section?: SettingsDetailSection) {
  const props = {
    navigation: { navigate },
    route: section
      ? { key: section, name: 'SettingsDetail', params: { section } }
      : { key: 'main', name: 'SettingsMain' },
  } as unknown as React.ComponentProps<typeof SettingsScreen>;
  return <SettingsScreen {...props} />;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockConfig = undefined;
  previousPlatform = Platform.OS;
  Platform.OS = 'android';
});

afterEach(async () => {
  await root?.unmount();
  Platform.OS = previousPlatform;
});

it('一级页面只挂载常用模块，入口位于服务器之后并跳转到对应二级页', async () => {
  root = await render(screen());
  for (const name of mainModules) {
    expect(hostNodes(root, name)).toHaveLength(1);
  }
  for (const [, name] of details) {
    expect(hostNodes(root, name)).toHaveLength(0);
  }
  hostNode(root, 'AppearanceSettings').props.onColorThemes();
  expect(navigate).toHaveBeenLastCalledWith('ColorThemes');
  const [sync, autoSwitch, ...otherEntries] = hostNodes(root, 'SettingItem');
  expect(autoSwitch.props.label).toBe('networkAutoSwitch.title');
  const entries = [sync, ...otherEntries];
  expect(entries).toHaveLength(details.length);
  for (const [index, [section]] of details.entries()) {
    expect(entries[index].props.label).toBe(`settings.${section}`);
    await fireEvent.press(entries[index]);
    expect(navigate).toHaveBeenLastCalledWith('SettingsDetail', { section });
  }
  const sections = root.container.queryAll((node) =>
    ['ServerSettings', 'SettingsSection'].includes(node.type)
  );
  expect(sections[0].type).toBe('ServerSettings');
  expect(sections[1].props.title).toBe('settings.generalSection');
  expect(sections[1].children[0]).toBe(entries[0]);
  expect(entries[0].props.label).toBe('settings.syncAndHistorySection');
});

it('iOS 设置首页不显示快捷操作，保留外观设置', async () => {
  Platform.OS = 'ios';
  root = await render(screen());
  expect(hostNodes(root, 'ShortcutSettings')).toHaveLength(0);
  expect(hostNodes(root, 'AppearanceSettings')).toHaveLength(1);
});

it.each(['ios', 'android'] as const)(
  '%s 列表自动避让导航栏，仅在提示条显示时给页面底部留白',
  async (platform) => {
    Platform.OS = platform;
    root = await render(screen());
    expect(hostNode(root, 'RCTScrollView').props.contentInsetAdjustmentBehavior).toBe('automatic');
    const bottomEdges = () =>
      hostNodes(root, 'SafeAreaView').map((view) => view.props.edges.bottom);
    expect(bottomEdges()).toEqual(platform === 'ios' ? [false] : []);
    await act(async () => hostNode(root, 'ServerSettings').props.showMessage('已保存', 'success'));
    expect(bottomEdges()).toEqual(platform === 'ios' ? [true] : []);
    await act(async () => hostNode(root, 'MessageToast').props.onMessageShown());
    expect(bottomEdges()).toEqual(platform === 'ios' ? [false] : []);
  }
);

it.each(details)('%s 只挂载所属模块，消息由页面统一展示', async (section, expected) => {
  root = await render(screen(section));
  expect(hostNodes(root, expected)).toHaveLength(1);
  for (const name of mainModules) {
    expect(hostNodes(root, name)).toHaveLength(0);
  }
  for (const [, name] of details) {
    if (name !== expected) {
      expect(hostNodes(root, name)).toHaveLength(0);
    }
  }
  if (section !== 'permissionsSection') {
    await act(async () => hostNode(root, expected).props.showMessage('已保存', 'success'));
    expect(hostNode(root, 'MessageToast').props.message).toEqual({
      text: '已保存',
      type: 'success',
    });
  }
  await root.rerender(screen());
  expect(hostNodes(root, expected)).toHaveLength(0);
  expect(hostNodes(root, 'ServerSettings')).toHaveLength(1);
});

it.each(['15.1', '16.0.2', '16.1', '26.5'])(
  'iOS %s 始终显示权限管理入口和详情',
  async (version) => {
    Platform.OS = 'ios';
    const originalVersion = Object.getOwnPropertyDescriptor(Platform, 'Version')!;
    try {
      Object.defineProperty(Platform, 'Version', { configurable: true, value: version });
      root = await render(screen());
      const labels = hostNodes(root, 'SettingItem').map((item) => item.props.label);
      expect(labels).toEqual([
        'settings.syncAndHistorySection',
        'networkAutoSwitch.title',
        'settings.permissionsSection',
        'settings.storageSection',
        'settings.logsAndDebugSection',
      ]);
      await root.rerender(screen('permissionsSection'));
      expect(hostNodes(root, 'PermissionsSettings')).toHaveLength(1);
    } finally {
      Object.defineProperty(Platform, 'Version', originalVersion);
    }
  }
);

it.each([
  ['ios', []],
  ['android', []],
  ['ios', [{ id: 'test' }]],
  ['android', [{ id: 'test' }]],
] as const)(
  '%s 服务器列表为 %j 时，自动切换紧跟同步和历史记录，一级页只提供导航',
  async (platform, servers) => {
    Platform.OS = platform;
    mockConfig = { servers: [...servers], networkAutoSwitch: { enabled: servers.length > 0 } };
    root = await render(screen());
    const [sync, autoSwitch] = hostNodes(root, 'SettingItem');
    expect(sync.props.label).toBe('settings.syncAndHistorySection');
    expect(autoSwitch.props.label).toBe('networkAutoSwitch.title');
    expect(autoSwitch.props.descriptionLink).toBeUndefined();
    expect(autoSwitch.queryAll((node) => node.type === 'ThemedSwitch')).toHaveLength(0);
    await fireEvent.press(autoSwitch);
    expect(navigate).toHaveBeenCalledWith('NetworkAutoSwitch');
  }
);

it.each(['android', 'ios'] as const)(
  '%s 的服务器新增和编辑打开设置页，只传服务器 ID',
  async (platform) => {
    Platform.OS = platform;
    root = await render(screen());
    const list = hostNode(root, 'ServerSettings');
    await act(async () => list.props.onAdd());
    expect(navigate).toHaveBeenLastCalledWith('ServerEditor');
    await act(async () => list.props.onEdit('server-1'));
    expect(navigate).toHaveBeenLastCalledWith('ServerEditor', { serverId: 'server-1' });
  }
);

it('从其他标签返回设置后才显示保存成功', async () => {
  const setParams = jest.fn();
  function SettingsRoute() {
    const [saved, setSaved] = React.useState<'updated' | undefined>('updated');
    const props = {
      navigation: {
        navigate,
        setParams: (params: { serverSaved?: 'updated' }) => {
          setParams(params);
          setSaved(params.serverSaved);
        },
      },
      route: { key: 'main', name: 'SettingsMain', params: { serverSaved: saved } },
    } as unknown as React.ComponentProps<typeof SettingsScreen>;
    return <SettingsScreen {...props} />;
  }
  mockFocused = false;
  try {
    root = await render(<SettingsRoute />);
    expect(setParams).not.toHaveBeenCalled();
    mockFocused = true;
    await root.rerender(<SettingsRoute />);
    expect(setParams).toHaveBeenCalledWith({ serverSaved: undefined });
    expect(hostNode(root, 'MessageToast').props.message.text).toBe('settings.serverUpdated');
  } finally {
    mockFocused = true;
  }
});
