import { act, render, type RenderResult } from '@testing-library/react-native';
import { hostNode, hostNodes } from '../helpers/renderer';
import { create } from 'zustand';
import { startHeadlessRuntime } from 'foreground-service';
import * as QuickActions from 'expo-quick-actions';
import { SyncDirection } from '@/types/sync';
import { moveTaskToBack } from 'native-util';
import { BackHandler, Linking, Platform, RootTagContext, type RootTag } from 'react-native';
import { finishQuickAction } from 'shortcut';
import App from '../../../App';
import { readIosShareData } from '@/utils/iosSharing';
import QuickActionApp from '@/QuickActionApp';
import ServiceRestartApp from '@/ServiceRestartApp';
import { startServiceRuntime, requestServiceRuntime } from '@/services/ServiceRuntime';
import { networkAutoSwitchService } from '@/services/NetworkAutoSwitchService';

jest.mock('react-native-gesture-handler', () => ({ GestureHandlerRootView: 'Root' }));
jest.mock('@/contexts/ThemeContext', () => ({ ThemeProvider: 'ThemeProvider' }));
jest.mock('@/contexts/I18nContext', () => ({ I18nProvider: 'I18nProvider' }));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: { isDark: false, colors: { surface: 'white' } } }),
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/i18n', () => ({ t: (key: string) => key }));
jest.mock('@/navigation/AppNavigator', () => ({ AppNavigator: 'AppNavigator' }));
jest.mock('@/screens/QuickTileLoadingScreen', () => ({ QuickTileLoadingScreen: 'QuickTile' }));
jest.mock('@/utils/iosSharing', () => ({ readIosShareData: jest.fn() }));
jest.mock('@/screens/DirectShareReceiveScreen', () => ({
  DirectShareReceiveScreen: 'DirectShare',
}));
jest.mock('@/utils/Logger', () => ({ initLogger: jest.fn() }));
jest.mock('foreground-service', () => ({ startHeadlessRuntime: jest.fn() }));
jest.mock('@/services/AppFoundation', () => ({ prepareAppFoundation: jest.fn() }));
jest.mock('@/longRunningTask/LongRunningTaskManager', () => ({ longRunningTaskManager: {} }));
jest.mock('expo-quick-actions', () => ({
  get initial() {
    return mockInitialShortcut;
  },
  addListener: jest.fn(() => ({ remove: jest.fn() })),
}));
jest.mock('native-util', () => ({ moveTaskToBack: jest.fn() }));
jest.mock('shortcut', () => ({
  setDynamicShortcuts: jest.fn(),
  finishQuickAction: jest.fn(async () => {}),
}));
jest.mock('@/services/ServiceRuntime', () => ({
  useForegroundRecovery: (selector: (pending: Promise<void> | null) => boolean) =>
    mockRecovery(selector),
  requestServiceRuntime: jest.fn(),
  startServiceRuntime: jest.fn(),
}));
jest.mock('@/services/NetworkAutoSwitchService', () => ({
  networkAutoSwitchService: { ensureCurrentServer: jest.fn() },
}));
jest.mock('@/stores', () => ({ useSettingsStore: () => mockSettingsStore() }));

const actualRuntime = jest.requireActual<typeof import('@/services/ServiceRuntime')>(
  '@/services/ServiceRuntime'
);

let mockInitialShortcut: QuickActions.Action | undefined;
const mockRecovery = create<Promise<void> | null>(() => null);
const mockLoadConfig = jest.fn(async () => {
  mockSettingsStore.setState({ isLoaded: true });
});
const mockSettingsStore = create(() => ({
  config: { hideFromRecents: false, debugUrlScheme: false },
  isLoaded: false,
  loadConfig: mockLoadConfig,
}));

let root: RenderResult;

beforeEach(() => {
  jest.clearAllMocks();
  mockInitialShortcut = undefined;
  mockRecovery.setState(null, true);
  Platform.OS = 'android';
  mockSettingsStore.setState({ isLoaded: false });
  jest.spyOn(Linking, 'getInitialURL').mockResolvedValue('syncclipboard://home');
  (networkAutoSwitchService.ensureCurrentServer as jest.Mock).mockResolvedValue(undefined);
  jest.mocked(requestServiceRuntime).mockResolvedValue(undefined);
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  await root?.unmount();
  jest.restoreAllMocks();
});

it.each([
  ['主界面', <App />, 'AppNavigator'],
  ['快捷磁贴', <QuickActionApp />, 'QuickTile'],
  [
    '分享',
    <QuickActionApp shareMode shareData={{ type: 'text', text: 'shared' }} />,
    'DirectShare',
  ],
  ['文本处理', <QuickActionApp text="selected" />, 'DirectShare'],
] as const)('%s 等待运行时完成启动后才挂载业务页面', async (_name, element, page) => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  jest.mocked(requestServiceRuntime).mockReturnValue(pending);
  root = await render(element);
  expect(hostNodes(root, page)).toHaveLength(0);
  expect(requestServiceRuntime).toHaveBeenCalledWith('ui');
  expect(mockLoadConfig).toHaveBeenCalledTimes(1);
  await act(async () => {
    finish();
  });
  expect(hostNodes(root, page)).toHaveLength(1);
  expect(startServiceRuntime).not.toHaveBeenCalled();
});

it.each([1, 2])('冷启动第 %i 次读取启动链接失败时仍进入首页', async (attempt) => {
  const getInitialURL = jest.mocked(Linking.getInitialURL);
  if (attempt === 2) {
    getInitialURL.mockResolvedValueOnce(null);
  }
  getInitialURL.mockRejectedValueOnce(new Error('Initial URL unavailable'));
  const startupRequested = new Promise<void>((resolve) => {
    jest.mocked(requestServiceRuntime).mockImplementationOnce(async () => resolve());
  });

  root = await render(<App />);
  await act(async () => {
    await startupRequested;
  });

  expect(getInitialURL).toHaveBeenCalledTimes(attempt);
  expect(requestServiceRuntime).toHaveBeenCalledTimes(1);
  expect(requestServiceRuntime).toHaveBeenCalledWith('ui');
  expect(hostNodes(root, 'AppNavigator')).toHaveLength(1);
  expect(hostNodes(root, 'QuickTile')).toHaveLength(0);
});

it('主界面冷启动深链等待运行时后执行磁贴操作', async () => {
  jest.mocked(Linking.getInitialURL).mockResolvedValue('syncclipboard://quick-upload');
  let finish!: () => void;
  jest.mocked(requestServiceRuntime).mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve;
    })
  );
  root = await render(<App />);
  expect(hostNodes(root, 'QuickTile')).toHaveLength(0);
  await act(async () => {
    finish();
  });
  expect(hostNodes(root, 'QuickTile')).toHaveLength(1);
});

it('iOS 主屏冷启动下载，再选择上传时使用新的浮层', async () => {
  Platform.OS = 'ios';
  mockInitialShortcut = { id: 'syncclipboard://quick-download', title: 'Download' };
  let finish!: () => void;
  jest.mocked(requestServiceRuntime).mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve;
    })
  );
  root = await render(<App />);
  expect(hostNodes(root, 'QuickTile')).toHaveLength(0);
  await act(async () => finish());
  const download = hostNode(root, 'QuickTile');
  expect(download.props.direction).toBe(SyncDirection.Download);
  const onShortcut = jest.mocked(QuickActions.addListener).mock.calls[0][0];
  await act(async () => onShortcut({ id: 'syncclipboard://quick-upload', title: 'Upload' }));
  const upload = hostNode(root, 'QuickTile');
  expect(upload).not.toBe(download);
  expect(upload.props.direction).toBe(SyncDirection.Upload);
});

it('再次主动选择同一主屏操作会重新执行', async () => {
  Platform.OS = 'ios';
  const shortcut = { id: 'syncclipboard://quick-upload', title: 'Upload' };
  mockInitialShortcut = shortcut;
  root = await render(<App />);
  const first = hostNode(root, 'QuickTile');
  const onShortcut = jest.mocked(QuickActions.addListener).mock.calls[0][0];
  await act(async () => onShortcut(shortcut));
  expect(hostNode(root, 'QuickTile')).not.toBe(first);
});

it('iOS 冷启动期间收到的分享在就绪后以浮动卡片显示', async () => {
  Platform.OS = 'ios';
  const shareData = { type: 'text', text: 'shared' } as const;
  jest.mocked(readIosShareData).mockReturnValueOnce(shareData);
  let finish!: () => void;
  jest.mocked(requestServiceRuntime).mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve;
    })
  );
  root = await render(<App />);
  expect(hostNodes(root, 'DirectShare')).toHaveLength(0);
  await act(async () => {
    finish();
  });
  const share = hostNode(root, 'DirectShare');
  expect(share.props.shareData).toBe(shareData);
  await act(async () => share.props.onComplete());
  expect(hostNodes(root, 'DirectShare')).toHaveLength(0);
});

async function mountIosApp() {
  Platform.OS = 'ios';
  const subscribe = jest.spyOn(Linking, 'addEventListener');
  root = await render(<App />);
  const onUrl = subscribe.mock.calls.find(([event]) => event === 'url')![1];
  const onShortcut = jest.mocked(QuickActions.addListener).mock.calls[0][0];
  return {
    shortcut: () => onShortcut({ id: 'syncclipboard://quick-upload', title: 'Upload' }),
    download: () => onUrl({ url: 'syncclipboard://quick-download?fg=0' }),
    share: () => onUrl({ url: 'syncclipboard://expo-sharing' }),
    unknown: () => onUrl({ url: 'syncclipboard://quick-download-other' }),
  };
}

function delayNextStartup() {
  let finish!: () => void;
  jest.mocked(requestServiceRuntime).mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    })
  );
  return () => act(async () => finish());
}

it.each(['shortcut', 'download'] as const)(
  'iOS %s 到达即取消分享，旧分享回调不能关闭新卡片',
  async (entry) => {
    jest.mocked(readIosShareData).mockReturnValueOnce({ type: 'text', text: 'first' });
    const actions = await mountIosApp();
    const first = hostNode(root, 'DirectShare').props;
    const resume = delayNextStartup();
    await act(async () => {
      void actions[entry]();
    });
    expect(hostNodes(root, 'DirectShare')).toHaveLength(0);
    expect(first.replacementSignal.aborted).toBe(true);
    expect(hostNodes(root, 'QuickTile')).toHaveLength(0);
    await resume();
    const quick = hostNode(root, 'QuickTile');
    await act(async () => first.onComplete());
    expect(hostNode(root, 'QuickTile')).toBe(quick);
    expect(quick.props.replacementSignal.aborted).toBe(false);
  }
);

it.each(['shortcut', 'download'] as const)('iOS 等待前台恢复的旧分享不能覆盖 %s', async (entry) => {
  const actions = await mountIosApp();
  const resume = delayNextStartup();
  jest.mocked(readIosShareData).mockReturnValueOnce({ type: 'text', text: 'late' });
  await act(async () => {
    await actions.share();
  });
  await act(async () => {
    await actions[entry]();
  });
  const quick = hostNode(root, 'QuickTile');
  await resume();
  expect(hostNode(root, 'QuickTile')).toBe(quick);
  expect(hostNodes(root, 'DirectShare')).toHaveLength(0);
});

it.each(['shortcut', 'download'] as const)(
  'iOS 等待恢复的 %s 不能覆盖后来的分享',
  async (entry) => {
    const actions = await mountIosApp();
    const resume = delayNextStartup();
    await act(async () => {
      void actions[entry]();
    });
    jest.mocked(readIosShareData).mockReturnValueOnce({ type: 'text', text: 'next' });
    await act(async () => {
      await actions.share();
    });
    const share = hostNode(root, 'DirectShare');
    await resume();
    expect(hostNode(root, 'DirectShare')).toBe(share);
    expect(hostNodes(root, 'QuickTile')).toHaveLength(0);
  }
);

it('iOS 未知深链不能取消当前分享', async () => {
  jest.mocked(readIosShareData).mockReturnValueOnce({ type: 'text', text: 'current' });
  const actions = await mountIosApp();
  const share = hostNode(root, 'DirectShare');
  await act(async () => {
    await actions.unknown();
  });
  expect(hostNode(root, 'DirectShare')).toBe(share);
  expect(share.props.replacementSignal.aborted).toBe(false);
});

it('iOS 空分享不打断下载，实际分享替换下载后忽略旧关闭和退后台请求', async () => {
  const actions = await mountIosApp();
  await act(async () => {
    await actions.download();
  });
  const quick = hostNode(root, 'QuickTile');
  const old = quick.props;
  await act(async () => {
    await actions.share();
  });
  expect(hostNode(root, 'QuickTile')).toBe(quick);
  jest.mocked(readIosShareData).mockReturnValueOnce({ type: 'text', text: 'next' });
  await act(async () => {
    await actions.share();
  });
  expect(old.replacementSignal.aborted).toBe(true);
  const share = hostNode(root, 'DirectShare');
  await act(async () => old.onLoadingComplete());
  expect(hostNode(root, 'DirectShare')).toBe(share);
  expect(moveTaskToBack).not.toHaveBeenCalled();
});

it('iOS 冷启动链接迟到时保留已执行的主屏操作', async () => {
  mockInitialShortcut = { id: 'syncclipboard://quick-upload', title: 'Upload' };
  let finish!: (url: string) => void;
  jest.mocked(Linking.getInitialURL).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  await mountIosApp();
  const upload = hostNode(root, 'QuickTile');
  await act(async () => finish('syncclipboard://quick-download'));
  expect(hostNode(root, 'QuickTile')).toBe(upload);
  expect(upload.props.direction).toBe(SyncDirection.Upload);
});

it('iOS 已启动的快捷操作可在下一条深链等待恢复时先完成', async () => {
  mockInitialShortcut = { id: 'syncclipboard://quick-upload', title: 'Upload' };
  const actions = await mountIosApp();
  const first = hostNode(root, 'QuickTile');
  const resume = delayNextStartup();
  await act(async () => {
    await actions.download();
  });
  expect(hostNode(root, 'QuickTile')).toBe(first);
  await act(async () => first.props.onLoadingComplete());
  await resume();
  expect(hostNode(root, 'QuickTile').props.direction).toBe(SyncDirection.Download);
});

it('iOS 快捷下载期间收到分享时用分享浮动卡片替换下载卡片', async () => {
  Platform.OS = 'ios';
  jest.mocked(Linking.getInitialURL).mockResolvedValue('syncclipboard://quick-download');
  const subscribe = jest.spyOn(Linking, 'addEventListener');
  root = await render(<App />);
  expect(hostNodes(root, 'QuickTile')).toHaveLength(1);
  const shareData = { type: 'text', text: 'shared' } as const;
  const onUrl = subscribe.mock.calls.find(([event]) => event === 'url')![1];
  await act(async () => {
    jest.mocked(readIosShareData).mockReturnValueOnce(shareData);
    onUrl({ url: 'syncclipboard://expo-sharing' });
  });
  expect(hostNodes(root, 'QuickTile')).toHaveLength(0);
  const share = hostNode(root, 'DirectShare');
  expect(share.props.shareData).toBe(shareData);
  await act(async () => share.props.onComplete());
  expect(hostNodes(root, 'DirectShare')).toHaveLength(0);
});

it('iOS 收到分享后忽略迟到的冷启动下载链接', async () => {
  Platform.OS = 'ios';
  let finish!: (url: string) => void;
  jest.mocked(Linking.getInitialURL).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  const shareData = { type: 'text', text: 'shared' } as const;
  jest.mocked(readIosShareData).mockReturnValueOnce(shareData);
  root = await render(<App />);
  expect(hostNode(root, 'DirectShare').props.shareData).toBe(shareData);
  await act(async () => finish('syncclipboard://quick-download'));
  expect(hostNodes(root, 'QuickTile')).toHaveLength(0);
  expect(hostNode(root, 'DirectShare').props.shareData).toBe(shareData);
});

it('分享页仍打开时再次收到同一组文件会挂载新的接收页', async () => {
  Platform.OS = 'ios';
  const subscribe = jest.spyOn(Linking, 'addEventListener');
  const shareData = {
    type: 'multiple' as const,
    uris: ['file:///one', 'file:///two'],
    dispose: jest.fn(),
  };
  jest.mocked(readIosShareData).mockReturnValueOnce(shareData);
  root = await render(<App />);
  const first = hostNode(root, 'DirectShare');
  const onUrl = subscribe.mock.calls.find(([event]) => event === 'url')![1];
  const closeFirst = first.props.onComplete;
  const nextDelivery = { ...shareData, dispose: jest.fn() };
  await act(async () => {
    jest.mocked(readIosShareData).mockReturnValueOnce(nextDelivery);
    onUrl({ url: 'syncclipboard://expo-sharing' });
  });
  const second = hostNode(root, 'DirectShare');
  expect(second).not.toBe(first);
  expect(shareData.dispose).toHaveBeenCalledTimes(1);
  expect(second.props.shareData).toBe(nextDelivery);
  await act(async () => closeFirst());
  expect(hostNode(root, 'DirectShare')).toBe(second);
  expect(nextDelivery.dispose).not.toHaveBeenCalled();
  await act(async () => second.props.onComplete());
  expect(nextDelivery.dispose).toHaveBeenCalledTimes(1);
});

it('分享尚在等待前台就被替换时立即释放附件，迟到的启动回调不再释放', async () => {
  const actions = await mountIosApp();
  const resume = delayNextStartup();
  const dispose = jest.fn();
  jest.mocked(readIosShareData).mockReturnValueOnce({ type: 'file', uri: 'file:///a', dispose });
  await act(async () => {
    actions.share();
  });
  expect(dispose).not.toHaveBeenCalled();
  await act(async () => {
    actions.download();
  });
  expect(dispose).toHaveBeenCalledTimes(1);
  await resume();
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(hostNodes(root, 'DirectShare')).toHaveLength(0);
});

it('主界面已挂载时新收到的深链也等待本次运行时请求', async () => {
  const subscribe = jest.spyOn(Linking, 'addEventListener');
  root = await render(<App />);
  expect(hostNodes(root, 'AppNavigator')).toHaveLength(1);
  let finish!: () => void;
  jest.mocked(requestServiceRuntime).mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve;
    })
  );
  const onUrl = subscribe.mock.calls.find(([event]) => event === 'url')![1];
  await act(async () => {
    onUrl({ url: 'syncclipboard://quick-download' });
  });
  expect(hostNodes(root, 'QuickTile')).toHaveLength(0);
  await act(async () => {
    finish();
  });
  expect(hostNodes(root, 'QuickTile')).toHaveLength(1);
});

it.each([
  ['主界面深链', <App />],
  ['快捷页', <QuickActionApp />],
] as const)('启动失败后，%s 仍然显示操作页', async (_name, element) => {
  jest.mocked(Linking.getInitialURL).mockResolvedValue('syncclipboard://quick-upload');
  const failure = new Error('Headless unavailable');
  jest.mocked(startHeadlessRuntime).mockRejectedValueOnce(failure);
  jest.mocked(requestServiceRuntime).mockImplementation(actualRuntime.requestServiceRuntime);
  root = await render(element);
  expect(startHeadlessRuntime).toHaveBeenCalledTimes(1);
  expect(console.error).toHaveBeenCalledWith('[ServiceRuntime] Startup failed:', failure);
  if (element.type === App) {
    expect(hostNodes(root, 'AppNavigator')).toHaveLength(1);
  }
  expect(requestServiceRuntime).toHaveBeenCalledWith('ui');
  expect(hostNodes(root, 'QuickTile')).toHaveLength(1);
});

it('快捷入口准备流程意外拒绝时仍显示操作页', async () => {
  jest.mocked(requestServiceRuntime).mockRejectedValueOnce(new Error('unexpected rejection'));
  root = await render(<QuickActionApp />);
  expect(hostNodes(root, 'QuickTile')).toHaveLength(1);
});

it('恢复入口只在运行时就绪后显示恢复成功', async () => {
  let finish!: () => void;
  jest.mocked(requestServiceRuntime).mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve;
    })
  );
  root = await render(<ServiceRestartApp />);
  expect(root.queryByText('syncStatus.serviceRestored')).toBeNull();
  await act(async () => {
    finish();
  });
  expect(root.getByText('syncStatus.serviceRestored')).toBeOnTheScreen();
});

it('恢复失败时显示失败提示', async () => {
  jest.mocked(requestServiceRuntime).mockRejectedValueOnce(new Error('Headless unavailable'));
  root = await render(<ServiceRestartApp />);
  expect(root.getByText('common.operationFailed')).toBeOnTheScreen();
});

it('恢复期间卸载主导航，恢复后重新挂载且不重放冷启动深链', async () => {
  const subscribe = jest.spyOn(Linking, 'addEventListener');
  jest.mocked(Linking.getInitialURL).mockResolvedValue('syncclipboard://quick-upload');
  root = await render(<App />);
  const original = hostNode(root, 'AppNavigator');
  const onComplete = hostNode(root, 'QuickTile').props.onLoadingComplete;
  await act(async () => mockRecovery.setState(Promise.resolve(), true));
  expect(hostNode(root, 'QuickTile').props.onLoadingComplete).toBe(onComplete);
  expect(hostNodes(root, 'AppNavigator')).toHaveLength(0);
  await act(async () => mockRecovery.setState(null, true));
  expect(hostNode(root, 'AppNavigator')).not.toBe(original);
  expect(hostNode(root, 'QuickTile').props.onLoadingComplete).toBe(onComplete);
  expect(Linking.getInitialURL).toHaveBeenCalledTimes(1);
  const onUrl = subscribe.mock.calls.find(([event]) => event === 'url')![1];
  await act(async () => {
    await onUrl({ url: 'syncclipboard://quick-upload' });
  });
  expect(hostNode(root, 'QuickTile').props.onLoadingComplete).not.toBe(onComplete);
});

it('主页恢复期间复用冷启动的等待画面', async () => {
  let finish!: () => void;
  jest.mocked(requestServiceRuntime).mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve;
    })
  );
  root = await render(<App />);
  const initialView = root.toJSON();
  await act(async () => finish());
  expect(hostNodes(root, 'AppNavigator')).toHaveLength(1);
  await act(async () => mockRecovery.setState(Promise.resolve(), true));
  expect(root.toJSON()).toEqual(initialView);
  await act(async () => mockRecovery.setState(null, true));
  expect(hostNodes(root, 'AppNavigator')).toHaveLength(1);
});

it('主页恢复期间独立快捷操作维持相同的界面和操作实例', async () => {
  root = await render(<QuickActionApp text="selection" />);
  const operation = hostNode(root, 'DirectShare');
  expect(operation.props.shareData).toEqual({ type: 'text', text: 'selection' });
  const quickView = root.toJSON();
  await act(async () => mockRecovery.setState(Promise.resolve(), true));
  expect(root.toJSON()).toEqual(quickView);
  expect(hostNode(root, 'DirectShare')).toBe(operation);
});

it.each([
  [
    '分享',
    <QuickActionApp shareMode shareData={{ type: 'text', text: 'shared' }} />,
    'DirectShare',
  ],
  ['选词', <QuickActionApp text="selected" />, 'DirectShare'],
  ['快捷上传', <QuickActionApp direction="upload" />, 'QuickTile'],
] as const)('主界面已挂载时，%s 只关闭自己的 Android 窗口', async (_, action, page) => {
  const mainTag = Symbol('main') as RootTag;
  const actionTag = Symbol('quickAction') as RootTag;
  const exit = jest.spyOn(BackHandler, 'exitApp').mockImplementation(() => {});
  root = await render(
    <>
      <RootTagContext.Provider value={mainTag}>
        <App />
      </RootTagContext.Provider>
      <RootTagContext.Provider value={actionTag}>{action}</RootTagContext.Provider>
    </>
  );
  const props = hostNode(root, page).props;
  await act(async () => (props.onComplete ?? props.onLoadingComplete)());
  expect(exit).not.toHaveBeenCalled();
  expect(moveTaskToBack).not.toHaveBeenCalled();
  expect(finishQuickAction).toHaveBeenCalledTimes(1);
  expect(finishQuickAction).toHaveBeenCalledWith(actionTag);
});
