import React, { act } from 'react';
import { mockHost } from '../helpers/renderer';
import TestRenderer from 'react-test-renderer';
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
  useNetworkAutoSwitch: () => ({ manualOverride: false }),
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
const testGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
let previousActEnvironment: boolean | undefined;
let previousPlatform: typeof Platform.OS;
let root: TestRenderer.ReactTestRenderer;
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
  previousActEnvironment = testGlobal.IS_REACT_ACT_ENVIRONMENT;
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  await act(async () => root?.unmount());
  Platform.OS = previousPlatform;
  testGlobal.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
});

it('一级页面只挂载常用模块，入口位于服务器之后并跳转到对应二级页', async () => {
  await act(async () => {
    root = TestRenderer.create(screen());
  });
  for (const name of mainModules) expect(root.root.findAllByType(mockHost(name))).toHaveLength(1);
  for (const [, name] of details) expect(root.root.findAllByType(mockHost(name))).toHaveLength(0);
  const entries = root.root.findAllByType(mockHost('SettingItem'));
  expect(entries).toHaveLength(details.length);
  for (const [index, [section]] of details.entries()) {
    expect(entries[index].props.label).toBe(`settings.${section}`);
    await act(async () => entries[index].props.onPress());
    expect(navigate).toHaveBeenLastCalledWith('SettingsDetail', { section });
  }
  const tree = root.toJSON();
  const content = 'children.0.children.0.children';
  expect(tree).toHaveProperty(`${content}.0.type`, 'ServerSettings');
  expect(tree).toHaveProperty(`${content}.1.props.title`, 'settings.generalSection');
  expect(tree).toHaveProperty(
    `${content}.1.children.0.props.label`,
    'settings.syncAndHistorySection'
  );
});

it.each(['ios', 'android'] as const)(
  '%s 仅原生底栏需要在提示条与列表之间切换安全区',
  async (platform) => {
    Platform.OS = platform;
    await act(async () => {
      root = TestRenderer.create(screen());
    });
    const bottomEdges = () =>
      root.root.findAllByType(mockHost('SafeAreaView')).map((view) => view.props.edges.bottom);
    expect(bottomEdges()).toEqual(platform === 'ios' ? [false, true] : []);
    await act(async () =>
      root.root.findByType(mockHost('ServerSettings')).props.showMessage('已保存', 'success')
    );
    expect(bottomEdges()).toEqual(platform === 'ios' ? [true, false] : []);
    await act(async () => root.root.findByType(mockHost('MessageToast')).props.onMessageShown());
    expect(bottomEdges()).toEqual(platform === 'ios' ? [false, true] : []);
  }
);

it.each(details)('%s 只挂载所属模块，消息由页面统一展示', async (section, expected) => {
  await act(async () => {
    root = TestRenderer.create(screen(section));
  });
  expect(root.root.findAllByType(mockHost(expected))).toHaveLength(1);
  for (const name of mainModules) expect(root.root.findAllByType(mockHost(name))).toHaveLength(0);
  for (const [, name] of details) {
    if (name !== expected) expect(root.root.findAllByType(mockHost(name))).toHaveLength(0);
  }
  if (section !== 'permissionsSection') {
    await act(async () =>
      root.root.findByType(mockHost(expected)).props.showMessage('已保存', 'success')
    );
    expect(root.root.findByType(mockHost('MessageToast')).props.message).toEqual({
      text: '已保存',
      type: 'success',
    });
  }
  await act(async () => {
    root.update(screen());
  });
  expect(root.root.findAllByType(mockHost(expected))).toHaveLength(0);
  expect(root.root.findAllByType(mockHost('ServerSettings'))).toHaveLength(1);
});

it.each(['15.1', '16.0.2', '16.1', '26.5'])(
  'iOS %s 始终显示权限管理入口和详情',
  async (version) => {
    Platform.OS = 'ios';
    const originalVersion = Object.getOwnPropertyDescriptor(Platform, 'Version')!;
    try {
      Object.defineProperty(Platform, 'Version', { configurable: true, value: version });
      await act(async () => {
        root = TestRenderer.create(screen());
      });
      const labels = root.root
        .findAllByType(mockHost('SettingItem'))
        .map((item) => item.props.label);
      expect(labels).toEqual([
        'settings.syncAndHistorySection',
        'settings.permissionsSection',
        'settings.storageSection',
        'settings.logsAndDebugSection',
      ]);
      await act(async () => root.update(screen('permissionsSection')));
      expect(root.root.findAllByType(mockHost('PermissionsSettings'))).toHaveLength(1);
    } finally {
      Object.defineProperty(Platform, 'Version', originalVersion);
    }
  }
);

it('配置服务器后，自动切换入口位于同步和历史记录之前并打开对应页面', async () => {
  mockConfig = { servers: [{ id: 'test' }], networkAutoSwitch: { enabled: true } };
  await act(async () => {
    root = TestRenderer.create(screen());
  });
  const [autoSwitch, sync] = root.root.findAllByType(mockHost('SettingItem'));
  expect(autoSwitch.props.label).toBe('networkAutoSwitch.title');
  expect(sync.props.label).toBe('settings.syncAndHistorySection');
  expect(autoSwitch.findByType(mockHost('ThemedSwitch')).props.value).toBe(true);
  await act(async () => autoSwitch.props.onPress());
  expect(navigate).toHaveBeenCalledWith('NetworkAutoSwitch');
});

it.each(['android', 'ios'] as const)(
  '%s 的服务器新增和编辑打开设置页，只传服务器 ID',
  async (platform) => {
    Platform.OS = platform;
    await act(async () => {
      root = TestRenderer.create(screen());
    });
    const list = root.root.findByType(mockHost('ServerSettings'));
    await act(async () => list.props.onAdd());
    expect(navigate).toHaveBeenLastCalledWith('ServerEditor');
    await act(async () => list.props.onEdit('server-1'));
    expect(navigate).toHaveBeenLastCalledWith('ServerEditor', { serverId: 'server-1' });
  }
);

it('从其他标签返回设置后才显示保存成功', async () => {
  const setParams = jest.fn();
  const props = {
    navigation: { navigate, setParams },
    route: { key: 'main', name: 'SettingsMain', params: { serverSaved: 'updated' } },
  } as unknown as React.ComponentProps<typeof SettingsScreen>;
  mockFocused = false;
  try {
    await act(async () => {
      root = TestRenderer.create(<SettingsScreen {...props} />);
    });
    expect(setParams).not.toHaveBeenCalled();
    mockFocused = true;
    setParams.mockImplementation(() => root.update(screen()));
    await act(async () => root.update(<SettingsScreen {...props} />));
    expect(setParams).toHaveBeenCalledWith({ serverSaved: undefined });
    expect(root.root.findByType(mockHost('MessageToast')).props.message.text).toBe(
      'settings.serverUpdated'
    );
  } finally {
    mockFocused = true;
  }
});
