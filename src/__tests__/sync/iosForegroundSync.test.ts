import '@/longRunningTask/registerTasks';
import { AppState, type AppStateStatus } from 'react-native';
import { clipboardMonitor } from '@/services/clipboard/ClipboardMonitor';
import { setTimer } from 'native-timer';
import { longRunningTaskManager } from '@/longRunningTask/LongRunningTaskManager';
import {
  getHistorySyncService,
  resetHistorySyncService,
} from '@/services/history/HistorySyncService';
import { remoteClipboardMonitor } from '@/services/sync/RemoteClipboardMonitor';
import { currentNetworkService } from '@/services/CurrentNetworkService';
import { networkAutoSwitchService } from '@/services/NetworkAutoSwitchService';
import { configService } from '@/services/ConfigService';
import { getAPIClient, type subscribeActiveClientChange } from '@/services/ClientFactory';
import { localClipboard } from '@/services/clipboard/LocalClipboard';
import { getClipboardChangedHandler } from '@/services/sync/ClipboardChangedHandler';
import { DEFAULT_APP_CONFIG } from '@/types/storage';
import type { ServerConfig } from '@/types/api';

jest.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: jest.fn() },
  Platform: { OS: 'ios' },
}));
jest.mock('@/services/ConfigService', () => ({
  configService: { getConfig: jest.fn(), getActiveServer: jest.fn(), subscribe: jest.fn() },
}));
jest.mock('@/services/ClientFactory', () => ({
  getAPIClient: jest.fn(),
  subscribeActiveClientChange: (listener: Parameters<typeof subscribeActiveClientChange>[0]) => {
    mockClientListeners.add(listener);
    return () => mockClientListeners.delete(listener);
  },
}));
jest.mock('@/services/clipboard/LocalClipboard', () => ({
  localClipboard: {
    getClipboardContent: jest.fn(),
    registerRemoteCopiedCallback: jest.fn(),
    registerCopyLifecycleCallbacks: jest.fn(),
  },
}));
jest.mock('@/services/sync/ClipboardChangedHandler', () => {
  const handler = {
    resetLastRemoteProfileHash: jest.fn(),
    handleAutoUpload: jest.fn(),
    processRemoteClipboardContent: jest.fn(),
  };
  return { getClipboardChangedHandler: () => handler };
});
jest.mock('@/services/history/HistoryTransferQueue', () => {
  const queue = { onTaskStatusChanged: jest.fn(), offTaskStatusChanged: jest.fn() };
  return { getHistoryTransferQueue: () => queue };
});
jest.mock('@/services/history/HistoryService', () => ({
  historyService: { addChangeCallback: jest.fn(), removeChangeCallback: jest.fn() },
}));
jest.mock('@/services/sync/SyncState', () => ({
  clipboardSyncState: {
    setRemoteContent: jest.fn(),
    resetRemoteCard: jest.fn(),
    getState: jest.fn(() => ({ remoteContent: null })),
    clearSyncError: jest.fn(),
    setSyncError: jest.fn(),
    clearDownloadState: jest.fn(),
  },
}));
jest.mock('shizuku-clipboard', () => ({}));
jest.mock('@/utils/clipboardProxy', () => ({}));
jest.mock('native-timer', () => ({ setTimer: jest.fn(), clearTimer: jest.fn() }));
jest.mock('signalr-client', () => ({ getSignalRClient: jest.fn() }));
jest.mock('@/longRunningTask/ShizukuRecoveryTask', () => ({}));
jest.mock('@/longRunningTask/ForegroundServiceTask', () => ({}));
jest.mock('@/longRunningTask/SmsForwardingTask', () => ({}));
jest.mock('@/services/history/HistorySyncService', () => {
  const service = { isRunning: () => true, ensureInitialized: jest.fn().mockResolvedValue(true) };
  return {
    getHistorySyncService: () => service,
    resetHistorySyncService: jest.fn(),
  };
});
jest.mock('@/services/sync/historyChangedHandler', () => ({
  createHistoryChangedHandler: jest.fn(),
}));
jest.mock('@/services/sync/historyTransferQueueChangedHandler', () => ({
  createTransferQueueChangedHandler: jest.fn(),
}));

const mockClientListeners = new Set<Parameters<typeof subscribeActiveClientChange>[0]>();
const onAppState = jest.mocked(AppState.addEventListener).mock.calls[0][1];
const [onCopy] = jest.mocked(localClipboard.registerCopyLifecycleCallbacks).mock.calls[0];
function setAppState(state: AppStateStatus) {
  AppState.currentState = state;
  onAppState(state);
}

const drain = () => new Promise<void>((resolve) => setImmediate(resolve));
const server: ServerConfig = { id: 'web', type: 'webdav', url: 'http://localhost' };
const getClipboard = jest.fn();
beforeEach(() => {
  jest.clearAllMocks();
  setAppState('active');
  jest.mocked(configService.getConfig).mockResolvedValue({
    ...DEFAULT_APP_CONFIG,
    localPollingInterval: 1234,
    remotePollingInterval: 4567,
  });
  jest.mocked(configService.getActiveServer).mockResolvedValue(server);
  jest.mocked(localClipboard.getClipboardContent).mockResolvedValue(null);
  jest.mocked(getAPIClient).mockResolvedValue({ getClipboard } as never);
  getClipboard.mockResolvedValue({ type: 'Text', text: 'remote', hash: 'remote' });
  jest.mocked(setTimer).mockImplementation((_tick, _interval, tag) => tag!);
});
afterEach(async () => {
  await longRunningTaskManager.stopAll();
  jest.restoreAllMocks();
});

it('粘贴授权、调整设置和 App 内复制都不重复读板，手动刷新可以重读', async () => {
  await longRunningTaskManager.startAll();
  await drain();
  setAppState('inactive');
  await longRunningTaskManager.refresh(true);
  setAppState('active');
  await longRunningTaskManager.startAll();
  await drain();
  expect(localClipboard.getClipboardContent).toHaveBeenCalledTimes(1);

  // 系统弹窗出现前开始的 App 内写入，在 inactive 期间完成仍应通知卡片。
  jest.mocked(configService.getConfig).mockResolvedValue(DEFAULT_APP_CONFIG);
  setAppState('inactive');
  await longRunningTaskManager.refresh(true);
  const written = { type: 'Text' as const, text: 'copied', hasData: false };
  await onCopy.onBeforeCopy();
  await onCopy.onAfterCopy(written);
  expect(getClipboardChangedHandler().handleAutoUpload).toHaveBeenCalledWith(written);
  expect(localClipboard.getClipboardContent).toHaveBeenCalledTimes(1);
  setAppState('active');
  await longRunningTaskManager.refresh();
  await clipboardMonitor.triggerCheck();
  expect(localClipboard.getClipboardContent).toHaveBeenCalledTimes(2);
});

it('iOS 历史任务启动和停止服务，配置刷新无需由任务转发', async () => {
  jest.spyOn(remoteClipboardMonitor, 'connect').mockResolvedValue(undefined);
  const activeServer: ServerConfig = { id: 'sync', type: 'syncclipboard', url: 'http://localhost' };
  jest.mocked(configService.getActiveServer).mockResolvedValue(activeServer);
  jest
    .mocked(configService.getConfig)
    .mockResolvedValue({ ...DEFAULT_APP_CONFIG, enableHistorySync: true });
  await longRunningTaskManager.startAll();
  expect(getHistorySyncService().ensureInitialized).toHaveBeenCalledWith();

  jest
    .mocked(configService.getConfig)
    .mockResolvedValue({ ...DEFAULT_APP_CONFIG, enableHistorySync: false });
  await longRunningTaskManager.refresh(true);
  expect(getHistorySyncService().ensureInitialized).toHaveBeenCalledTimes(1);
  await longRunningTaskManager.stopAll();
  expect(resetHistorySyncService).toHaveBeenCalled();
});

it('重命名服务器时保留远端处理，客户端被替换时立即取消旧处理', async () => {
  const config = { ...DEFAULT_APP_CONFIG, servers: [server], activeServerIndex: 0 };
  jest.mocked(configService.getConfig).mockResolvedValue(config);
  await longRunningTaskManager.startAll();
  await drain();
  const reset = jest.mocked(getClipboardChangedHandler().resetLastRemoteProfileHash);
  reset.mockClear();

  jest.mocked(configService.getConfig).mockResolvedValue({
    ...config,
    servers: [{ ...server, name: 'Home' }],
  });
  await longRunningTaskManager.refresh(true);
  expect(reset).not.toHaveBeenCalled();

  for (const listener of mockClientListeners) {
    listener(null);
  }
  expect(reset).toHaveBeenCalledTimes(1);
});

it('离线保持当前服务器时启动原有轮询，inactive 不重复选服', async () => {
  const config = {
    ...DEFAULT_APP_CONFIG,
    servers: [server],
    activeServerIndex: 0,
    networkAutoSwitch: { ...DEFAULT_APP_CONFIG.networkAutoSwitch, enabled: true },
  };
  jest.mocked(configService.getConfig).mockResolvedValue(config);
  jest.spyOn(currentNetworkService, 'subscribe').mockReturnValue(() => {});
  const snapshot = jest.spyOn(currentNetworkService, 'getSnapshot').mockResolvedValue({
    type: 'none',
    isConnected: false,
    isInternetReachable: false,
    ssid: null,
    ipAddresses: [],
    unavailableReasons: [],
    capturedAt: 0,
  });
  await longRunningTaskManager.startAll();
  await drain();
  expect(getClipboard).toHaveBeenCalled();
  expect(snapshot).toHaveBeenCalledTimes(1);
  snapshot.mockResolvedValue({
    type: 'wifi',
    isConnected: true,
    isInternetReachable: true,
    ssid: 'Home',
    ipAddresses: [],
    unavailableReasons: [],
    capturedAt: 1,
  });
  await networkAutoSwitchService.refresh();
  await drain();
  expect(snapshot).toHaveBeenCalledTimes(2);
  snapshot.mockClear();
  setAppState('inactive');
  setAppState('active');
  await networkAutoSwitchService.ensureCurrentServer();
  expect(snapshot).not.toHaveBeenCalled();
  setAppState('background');
  setAppState('active');
  await Promise.all([
    longRunningTaskManager.refresh(),
    networkAutoSwitchService.ensureCurrentServer(),
  ]);
  expect(snapshot).toHaveBeenCalledTimes(1);
});

it('冷启动首次快照失效时，监听器等到新快照完成才拉取', async () => {
  jest.mocked(configService.getConfig).mockResolvedValue({
    ...DEFAULT_APP_CONFIG,
    servers: [server],
    activeServerIndex: 0,
    networkAutoSwitch: { ...DEFAULT_APP_CONFIG.networkAutoSwitch, enabled: true },
  });
  const subscription = jest.spyOn(currentNetworkService, 'subscribe').mockReturnValue(() => {});
  const wifi = {
    type: 'wifi' as const,
    isConnected: true,
    isInternetReachable: true,
    ssid: 'Office',
    ipAddresses: [],
    unavailableReasons: [],
    capturedAt: 1,
  };
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const snapshot = jest
    .spyOn(currentNetworkService, 'getSnapshot')
    .mockImplementationOnce(async () => {
      subscription.mock.calls[0][0]();
      return wifi;
    })
    .mockImplementation(async () => {
      await pending;
      return wifi;
    });
  const startup = longRunningTaskManager.startAll();
  try {
    await drain();
    expect(snapshot).toHaveBeenCalledTimes(2);
    expect(getClipboard).not.toHaveBeenCalled();
  } finally {
    release();
    await startup;
    await drain();
  }
  expect(getClipboard).toHaveBeenCalled();
});
