import React from 'react';
// @ts-expect-error React Native 的 Jest 依赖提供 renderer，但未附带类型声明。
import TestRenderer, { act } from 'react-test-renderer';
import { create } from 'zustand';
import { Linking, Platform } from 'react-native';
import App from '../../../App';
import { readIosShareData } from '@/utils/iosSharing';
import QuickActionApp from '@/QuickActionApp';
import { AppNavigator } from '@/navigation/AppNavigator';
import { DirectShareReceiveScreen } from '@/screens/DirectShareReceiveScreen';
import { ProcessTextScreen } from '@/screens/ProcessTextScreen';
import { QuickTileLoadingScreen } from '@/screens/QuickTileLoadingScreen';
import { startServiceRuntime, waitForForegroundRuntime } from '@/services/ServiceRuntime';
import { networkAutoSwitchService } from '@/services/NetworkAutoSwitchService';

jest.mock('react-native-gesture-handler', () => ({ GestureHandlerRootView: 'Root' }));
jest.mock('@/contexts/ThemeContext', () => ({ ThemeProvider: 'ThemeProvider' }));
jest.mock('@/contexts/I18nContext', () => ({ I18nProvider: 'I18nProvider' }));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: { isDark: false, colors: { surface: 'white' } } }),
}));
jest.mock('@/i18n', () => ({}));
jest.mock('@/navigation/AppNavigator', () => ({ AppNavigator: 'AppNavigator' }));
jest.mock('@/screens/QuickTileLoadingScreen', () => ({ QuickTileLoadingScreen: 'QuickTile' }));
jest.mock('@/utils/iosSharing', () => ({ readIosShareData: jest.fn() }));
jest.mock('@/screens/ProcessTextScreen', () => ({ ProcessTextScreen: 'ProcessText' }));
jest.mock('@/screens/DirectShareReceiveScreen', () => ({
  DirectShareReceiveScreen: 'DirectShare',
}));
jest.mock('@/utils/Logger', () => ({ initLogger: jest.fn() }));
jest.mock('shortcut', () => ({ setDynamicShortcuts: jest.fn() }));
jest.mock('@/services/ServiceRuntime', () => ({
  waitForForegroundRuntime: jest.fn(),
  startServiceRuntime: jest.fn(),
}));
jest.mock('@/services/NetworkAutoSwitchService', () => ({
  networkAutoSwitchService: { ensureCurrentServer: jest.fn() },
}));
jest.mock('@/stores', () => ({ useSettingsStore: () => mockSettingsStore() }));

const mockLoadConfig = jest.fn(async () => {
  mockSettingsStore.setState({ isLoaded: true });
});
const mockSettingsStore = create(() => ({
  config: { hideFromRecents: false, debugUrlScheme: false },
  isLoaded: false,
  loadConfig: mockLoadConfig,
}));

const testGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
let originalActEnvironment: boolean | undefined;
let root: ReturnType<typeof TestRenderer.create>;

beforeEach(() => {
  jest.clearAllMocks();
  Platform.OS = 'android';
  originalActEnvironment = testGlobal.IS_REACT_ACT_ENVIRONMENT;
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  mockSettingsStore.setState({ isLoaded: false });
  jest.spyOn(Linking, 'getInitialURL').mockResolvedValue('syncclipboard://home');
  (networkAutoSwitchService.ensureCurrentServer as jest.Mock).mockResolvedValue(undefined);
  jest.mocked(waitForForegroundRuntime).mockResolvedValue(true);
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  await act(async () => root?.unmount());
  jest.restoreAllMocks();
  testGlobal.IS_REACT_ACT_ENVIRONMENT = originalActEnvironment;
});

it.each([
  ['主界面', <App />, AppNavigator],
  ['快捷磁贴', <QuickActionApp />, QuickTileLoadingScreen],
  [
    '分享',
    <QuickActionApp shareMode shareData={{ type: 'text', text: 'shared' }} />,
    DirectShareReceiveScreen,
  ],
  ['文本处理', <QuickActionApp text="selected" />, ProcessTextScreen],
] as const)('%s 等待运行时完成启动后才挂载业务页面', async (_name, element, page) => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  jest.mocked(waitForForegroundRuntime).mockReturnValue(pending.then(() => true));
  await act(async () => {
    root = TestRenderer.create(element);
  });
  expect(root.root.findAllByType(page)).toHaveLength(0);
  expect(waitForForegroundRuntime).toHaveBeenCalled();
  expect(mockLoadConfig).toHaveBeenCalledTimes(1);
  await act(async () => {
    finish();
  });
  expect(root.root.findAllByType(page)).toHaveLength(1);
  expect(startServiceRuntime).not.toHaveBeenCalled();
});

it('主界面冷启动深链等待运行时后执行磁贴操作', async () => {
  jest.mocked(Linking.getInitialURL).mockResolvedValue('syncclipboard://quick-upload');
  let finish!: () => void;
  jest.mocked(waitForForegroundRuntime).mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve;
    }).then(() => true)
  );
  await act(async () => {
    root = TestRenderer.create(<App />);
  });
  expect(root.root.findAllByType(QuickTileLoadingScreen)).toHaveLength(0);
  await act(async () => {
    finish();
  });
  expect(root.root.findAllByType(QuickTileLoadingScreen)).toHaveLength(1);
});

it('iOS 冷启动期间收到的分享在就绪后交给接收页', async () => {
  Platform.OS = 'ios';
  const shareData = { type: 'text', text: 'shared' } as const;
  jest.mocked(readIosShareData).mockReturnValueOnce(shareData);
  let finish!: (ready: boolean) => void;
  jest.mocked(waitForForegroundRuntime).mockReturnValue(
    new Promise<boolean>((resolve) => {
      finish = resolve;
    })
  );
  await act(async () => {
    root = TestRenderer.create(<App />);
  });
  expect(root.root.findAllByType(DirectShareReceiveScreen)).toHaveLength(0);
  await act(async () => {
    finish(true);
  });
  expect(root.root.findByType(DirectShareReceiveScreen).props.shareData).toBe(shareData);
});

it('主界面已挂载时新收到的深链也等待本次运行时请求', async () => {
  const subscribe = jest.spyOn(Linking, 'addEventListener');
  await act(async () => {
    root = TestRenderer.create(<App />);
  });
  expect(root.root.findAllByType(AppNavigator)).toHaveLength(1);
  let finish!: () => void;
  jest.mocked(waitForForegroundRuntime).mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve;
    }).then(() => true)
  );
  const onUrl = subscribe.mock.calls.find(([event]) => event === 'url')![1];
  await act(async () => {
    onUrl({ url: 'syncclipboard://quick-download' });
  });
  expect(root.root.findAllByType(QuickTileLoadingScreen)).toHaveLength(0);
  await act(async () => {
    finish();
  });
  expect(root.root.findAllByType(QuickTileLoadingScreen)).toHaveLength(1);
});

it('运行时启动失败后，主界面继续加载并显示本次深链对应的操作页', async () => {
  jest.mocked(Linking.getInitialURL).mockResolvedValue('syncclipboard://quick-upload');
  jest.mocked(waitForForegroundRuntime).mockResolvedValue(false);
  await act(async () => {
    root = TestRenderer.create(<App />);
  });
  expect(root.root.findAllByType(AppNavigator)).toHaveLength(1);
  expect(root.root.findAllByType(QuickTileLoadingScreen)).toHaveLength(1);
});

it('运行时启动失败后，快捷页继续加载', async () => {
  jest.mocked(waitForForegroundRuntime).mockResolvedValue(false);
  await act(async () => {
    root = TestRenderer.create(<QuickActionApp />);
  });
  expect(root.root.findAllByType(QuickTileLoadingScreen)).toHaveLength(1);
});

it('快捷页仍等待服务器选择完成后显示', async () => {
  mockSettingsStore.setState({ isLoaded: true });
  let finish!: () => void;
  (networkAutoSwitchService.ensureCurrentServer as jest.Mock).mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve;
    })
  );
  await act(async () => {
    root = TestRenderer.create(<QuickActionApp />);
  });
  expect(root.toJSON()).toBeNull();
  await act(async () => {
    finish();
  });
  expect(root.root.findAllByType(QuickTileLoadingScreen)).toHaveLength(1);
});
