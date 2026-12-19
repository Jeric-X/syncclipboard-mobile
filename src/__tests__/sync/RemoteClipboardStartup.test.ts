import { AppState } from 'react-native';
import { RemoteClipboardMonitorTask } from '@/longRunningTask/RemoteClipboardMonitorTask';
import { remoteClipboardMonitor } from '@/services/sync/RemoteClipboardMonitor';
import { configService } from '@/services/ConfigService';
import { getAPIClient, subscribeActiveClientChange } from '@/services/ClientFactory';
import { clearTimer, setTimer } from 'native-timer';
import { SyncClipboardClient } from '@/api/clients/SyncClipboardClient';
import { clipboardSyncState } from '@/services/sync/SyncState';

jest.mock('@/services/ConfigService', () => ({
  configService: { getConfig: jest.fn(), getActiveServer: jest.fn() },
}));
jest.mock('@/services/ClientFactory', () => ({
  getAPIClient: jest.fn(),
  subscribeActiveClientChange: jest.fn(),
}));
jest.mock('@/services/sync/SyncState', () => ({
  clipboardSyncState: {
    setRemoteContent: jest.fn(),
    setSyncError: jest.fn(),
    clearSyncError: jest.fn(),
  },
}));
jest.mock('native-timer', () => ({ setTimer: jest.fn(), clearTimer: jest.fn() }));
jest.mock('@/api/clients/SyncClipboardClient', () => ({ SyncClipboardClient: class {} }));

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const server = { id: 'a', type: 'syncclipboard' as const, url: 'https://a.example' };
type ProfileSubscription = Parameters<SyncClipboardClient['subscribeRemoteClipboardChanged']>;
const client = {
  connectSignalR: jest.fn(),
  disconnectSignalR: jest.fn(),
  isSignalRConnected: jest.fn(),
  subscribeRemoteClipboardChanged: jest.fn<() => void, ProfileSubscription>(() => () => {}),
};
let task: RemoteClipboardMonitorTask;
let getClipboard: jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(subscribeActiveClientChange).mockReturnValue(jest.fn());
  client.connectSignalR.mockReset().mockResolvedValue(undefined);
  client.disconnectSignalR.mockResolvedValue(undefined);
  client.isSignalRConnected.mockReturnValue(true);
  jest.mocked(configService.getConfig).mockResolvedValue({ remotePollingInterval: 3000 } as never);
  jest.mocked(configService.getActiveServer).mockResolvedValue(server);
  getClipboard = jest.fn().mockResolvedValue({ type: 'Text', text: 'ready', hash: 'ready' });
  jest
    .mocked(getAPIClient)
    .mockResolvedValue(
      Object.assign(new SyncClipboardClient({ baseURL: server.url }), client, { getClipboard })
    );
  task = new RemoteClipboardMonitorTask();
});
afterEach(async () => {
  await task.stop();
});

it('无服务器启动后保持运行，选中服务器时建立监听', async () => {
  jest.mocked(configService.getActiveServer).mockResolvedValue(null);
  await task.start();
  expect(task.isRunning()).toBe(true);
  expect(clipboardSyncState.setRemoteContent).toHaveBeenCalledWith(null);
  expect(client.connectSignalR).not.toHaveBeenCalled();

  jest.mocked(configService.getActiveServer).mockResolvedValue(server);
  jest.mocked(subscribeActiveClientChange).mock.calls[0][0](await getAPIClient());
  await task.onConfigChanged();
  await flush();
  expect(task.isRunning()).toBe(true);
  expect(client.connectSignalR).toHaveBeenCalledTimes(1);
});

it('取消选择服务器时移除监听并清空卡片，任务保持运行', async () => {
  await task.start();
  await flush();
  expect(remoteClipboardMonitor.isConnected()).toBe(true);

  jest.mocked(configService.getActiveServer).mockResolvedValue(null);
  jest.mocked(subscribeActiveClientChange).mock.calls[0][0](null);
  expect(remoteClipboardMonitor.isConnected()).toBe(false);
  await task.onConfigChanged();
  expect(clipboardSyncState.setRemoteContent).toHaveBeenCalledWith(null);
  expect(task.isRunning()).toBe(true);
});

it('远程拉取未完成时启动和前台恢复立即完成，重复入口共用一次请求', async () => {
  let complete!: () => void;
  getClipboard.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        complete = resolve;
      })
  );
  const started = jest.fn();
  const foreground = jest.fn();
  void task.start().then(started);
  await flush();
  void task.onForeground().then(foreground);
  await flush();
  expect(started).toHaveBeenCalledTimes(1);
  expect(foreground).toHaveBeenCalledTimes(1);
  expect(client.connectSignalR).toHaveBeenCalledTimes(1);
  expect(getClipboard).toHaveBeenCalledTimes(1);
  await task.stop();
  complete();
  await flush();
});

it('停止期间未完成的连接返回后不能重新拉取或恢复连接状态', async () => {
  let connected!: () => void;
  client.connectSignalR.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        connected = resolve;
      })
  );
  void task.start();
  await flush();
  await task.stop();
  connected();
  await flush();
  expect(remoteClipboardMonitor.isConnected()).toBe(false);
  expect(getClipboard).not.toHaveBeenCalled();
  expect(client.disconnectSignalR).toHaveBeenCalled();
});

it('服务器切换后忽略旧请求的迟到结果，仅发布新服务器内容', async () => {
  const received = jest.fn();
  remoteClipboardMonitor.addCallback(received);
  let oldResult!: (value: unknown) => void;
  getClipboard.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        oldResult = resolve;
      })
  );
  void task.start();
  await flush();
  jest
    .mocked(configService.getActiveServer)
    .mockResolvedValue({ ...server, id: 'b', url: 'https://b.example' });
  jest.mocked(subscribeActiveClientChange).mock.calls[0][0](await getAPIClient());
  await task.onConfigChanged();
  await flush();
  oldResult({ type: 'Text', text: 'stale', hash: 'stale' });
  await flush();
  expect(received.mock.calls.map(([content]) => content.text)).toEqual(['ready']);
  remoteClipboardMonitor.removeCallback(received);
});

it('握手期间切服立即丢弃 A 的回调，B 的首次读取和后续推送仍可送达', async () => {
  const received = jest.fn();
  remoteClipboardMonitor.addCallback(received);
  let finishHandshake!: () => void;
  client.connectSignalR.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishHandshake = resolve;
      })
  );
  const clientB = Object.assign(new SyncClipboardClient({ baseURL: server.url }), {
    ...client,
    subscribeRemoteClipboardChanged: jest.fn<() => void, ProfileSubscription>(() => () => {}),
    getClipboard: jest.fn().mockResolvedValue({ type: 'Text', hash: 'B', text: 'B' }),
  });
  try {
    await task.start();
    await flush();
    const [onOldProfile, onOldState] = jest.mocked(client.subscribeRemoteClipboardChanged).mock
      .calls[0];
    jest.mocked(getAPIClient).mockResolvedValue(clientB);
    // 模拟 Factory 已替换实例，但任务管理器尚未分发配置变化。
    jest.mocked(subscribeActiveClientChange).mock.calls[0][0](clientB);
    onOldProfile({ type: 'Text', text: 'A', hash: 'A', hasData: false, size: 1 });
    onOldState('CONNECTED');
    await flush();
    expect(received).not.toHaveBeenCalled();
    expect(clientB.getClipboard).not.toHaveBeenCalled();

    await task.onConfigChanged();
    await flush();
    finishHandshake();
    await flush();
    expect(clientB.getClipboard).toHaveBeenCalledTimes(1);
    const [onNewProfile] = clientB.subscribeRemoteClipboardChanged.mock.calls[0];
    onOldState('DISCONNECTED');
    onOldProfile({ type: 'Text', text: 'late A', hash: 'late A', hasData: false, size: 6 });
    onNewProfile({ type: 'Text', text: 'next B', hash: 'next B', hasData: false, size: 6 });
    expect(received.mock.calls.map(([content]) => content.text)).toEqual(['B', 'next B']);
    expect(clipboardSyncState.setSyncError).not.toHaveBeenCalled();
  } finally {
    remoteClipboardMonitor.removeCallback(received);
  }
});

it('切服后已排队的旧轮询不能借用新客户端读取剪贴板', async () => {
  jest.mocked(configService.getActiveServer).mockResolvedValue({ ...server, type: 'webdav' });
  const timers = new Map<string, () => void>();
  let sequence = 0;
  jest.mocked(setTimer).mockImplementation((tick, _interval, tag) => {
    const timerTag = tag ?? String(++sequence);
    timers.set(timerTag, tick);
    return timerTag;
  });
  jest.mocked(clearTimer).mockImplementation((tag) => {
    timers.delete(tag);
  });
  await task.start();
  await flush();
  const [oldTick] = jest.mocked(setTimer).mock.calls[0];
  const oldTag = jest.mocked(setTimer).mock.results[0].value;

  const clientB = Object.assign(new SyncClipboardClient({ baseURL: server.url }), {
    getClipboard: jest.fn().mockResolvedValue({ type: 'Text', hash: 'B', text: 'B' }),
  });
  jest.mocked(getAPIClient).mockResolvedValue(clientB);
  jest.mocked(subscribeActiveClientChange).mock.calls[0][0](clientB);
  oldTick();
  await flush();
  expect(clientB.getClipboard).not.toHaveBeenCalled();

  await task.onConfigChanged();
  await flush();
  expect(setTimer).toHaveBeenCalledTimes(2);
  // Android 按原生事件的标签查找当前回调，事件可能在 B 开始轮询后才送达。
  timers.get(oldTag)?.();
  await flush();
  expect(clientB.getClipboard).toHaveBeenCalledTimes(1);
});

it('无法创建客户端时报告错误，切换后端时不会遗留旧的轮询', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    jest.mocked(getAPIClient).mockRejectedValue(new Error('Server URL is required'));
    jest
      .mocked(configService.getActiveServer)
      .mockResolvedValue({ ...server, type: 'webdav', url: '' });
    await task.start();
    await flush();
    expect(clipboardSyncState.setSyncError).toHaveBeenCalled();
    jest.mocked(configService.getActiveServer).mockResolvedValue({ ...server, url: '' });
    await task.onConfigChanged();
    await flush();
    expect(setTimer).not.toHaveBeenCalled();
  } finally {
    log.mockRestore();
  }
});

it('退后台断开后忽略旧轮询客户端的初始化错误', async () => {
  jest.mocked(configService.getActiveServer).mockResolvedValue({ ...server, type: 'webdav' });
  let fail!: (error: Error) => void;
  jest.mocked(getAPIClient).mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        fail = reject;
      })
  );
  await task.start();
  await flush();
  await task.onBackground();
  fail(new Error('old client'));
  await flush();
  expect(clipboardSyncState.setSyncError).not.toHaveBeenCalled();
});

it('异步连接失败更新错误状态，不使任务启动失败', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    client.connectSignalR.mockRejectedValue(new Error('offline'));
    await task.start();
    await flush();
    expect(task.isRunning()).toBe(true);
    expect(clipboardSyncState.setSyncError).toHaveBeenCalled();
  } finally {
    log.mockRestore();
  }
});

it('SignalR 断线但 HTTP 仍可用时，回到前台仍拉取最新内容', async () => {
  await task.start();
  await flush();
  expect(getClipboard).toHaveBeenCalledTimes(1);
  client.isSignalRConnected.mockReturnValue(false);
  await task.onForeground();
  await flush();
  expect(getClipboard).toHaveBeenCalledTimes(2);
});

it('后台监听已关闭时，客户端配置变更不能重新建立连接', async () => {
  const before = AppState.currentState;
  AppState.currentState = 'background';
  try {
    await task.start();
    await task.onConfigChanged();
    await flush();
    expect(client.connectSignalR).not.toHaveBeenCalled();
    AppState.currentState = 'active';
    await task.onForeground();
    await flush();
    expect(client.connectSignalR).toHaveBeenCalledTimes(1);
  } finally {
    AppState.currentState = before;
  }
});
