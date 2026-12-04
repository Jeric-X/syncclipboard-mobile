import { HubConnectionBuilder } from '@microsoft/signalr';
import { configService } from '../../services/ConfigService';
import { remoteClipboardMonitor } from '../../services/sync/RemoteClipboardMonitor';
import { clipboardSyncState } from '../../services/sync/SyncState';
import type { ServerConfig } from '../../types/api';

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn().mockResolvedValue(null),
  setItem: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('expo-modules-core', () => ({ requireNativeModule: jest.fn() }));
jest.mock('@microsoft/signalr', () => ({
  HubConnectionBuilder: jest.fn(),
  LogLevel: { Information: 2 },
  HubConnectionState: { Connected: 'Connected' },
}));
jest.mock('../../services/ClientFactory', () => ({ getAPIClient: jest.fn() }));
jest.mock('native-timer', () => ({}));

const a: ServerConfig = { id: 'a', name: 'A', type: 'syncclipboard', url: 'https://a.example' };
const b: ServerConfig = { id: 'b', name: 'B', type: 'syncclipboard', url: 'https://b.example' };

function makeHub() {
  return {
    start: jest.fn(async () => {}),
    stop: jest.fn(async () => {}),
    on: jest.fn(),
    onreconnecting: jest.fn(),
    onreconnected: jest.fn<void, [() => void]>(),
    onclose: jest.fn(),
  };
}

describe('SignalR 握手后的读取', () => {
  let hub: ReturnType<typeof makeHub>;

  beforeEach(async () => {
    jest.clearAllMocks();
    await configService.resetConfig();
    await configService.addServer(a);
    await configService.addServer(b);
    hub = makeHub();
    const builder = {
      withUrl: jest.fn().mockReturnThis(),
      withAutomaticReconnect: jest.fn().mockReturnThis(),
      configureLogging: jest.fn().mockReturnThis(),
      build: () => hub,
    };
    jest.mocked(HubConnectionBuilder).mockReturnValue(builder as unknown as HubConnectionBuilder);
    jest.spyOn(remoteClipboardMonitor, 'refresh').mockResolvedValue(undefined);
  });

  afterEach(async () => {
    await remoteClipboardMonitor.disconnect();
    jest.restoreAllMocks();
  });

  it('连接异常仍由监听器处理，但启动日志必须记录失败', async () => {
    const info = jest.spyOn(console, 'info').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const setError = jest.spyOn(clipboardSyncState, 'setSyncError');
    hub.start.mockRejectedValueOnce(new Error('unauthorized'));
    await expect(remoteClipboardMonitor.connect()).resolves.toBeUndefined();
    expect(setError).toHaveBeenCalled();
    const events = info.mock.calls.map(([line]) =>
      JSON.parse(String(line).replace('[StartupTiming] ', ''))
    );
    expect(events).toContainEqual(
      expect.objectContaining({ stage: 'remote.connectSignalR', event: 'end', succeeded: false })
    );
  });

  it.each([
    ['切换服务器', () => configService.setActiveServerById('b')],
    ['取消选择', () => configService.setActiveServerById(null)],
    ['变更同一服务器的账号', () => configService.updateServer(0, { username: 'other' })],
  ] as const)('握手期间%s，旧连接的握手和重连均跳过读取', async (_, switchServer) => {
    hub.start.mockImplementationOnce(async () => {
      await switchServer();
    });
    await remoteClipboardMonitor.connect();
    const oldHub = hub;
    oldHub.onreconnected.mock.calls[0][0]();
    expect(remoteClipboardMonitor.refresh).not.toHaveBeenCalled();

    await remoteClipboardMonitor.disconnect();
    await configService.setActiveServerById('b');
    hub = makeHub();
    await remoteClipboardMonitor.connect();
    expect(remoteClipboardMonitor.refresh).toHaveBeenCalledTimes(1);
    oldHub.onreconnected.mock.calls[0][0]();
    expect(remoteClipboardMonitor.refresh).toHaveBeenCalledTimes(1);
    hub.onreconnected.mock.calls[0][0]();
    expect(remoteClipboardMonitor.refresh).toHaveBeenCalledTimes(2);
  });
});

it('活动服务器信号只随活动配置失效，切回 A 产生新信号', async () => {
  await configService.resetConfig();
  await configService.addServer(a);
  await configService.addServer(b);
  const first = await configService.getActiveServerBinding();
  await configService.updateModule('sync', { autoSync: false });
  await configService.updateServer(1, { username: 'unused' });
  expect(first.signal.aborted).toBe(false);
  const change = configService.setActiveServerById('b');
  const reading = configService.getActiveServerBinding();
  await change;
  const second = await reading;
  expect(first.signal.aborted).toBe(true);
  expect(second.server?.id).toBe('b');
  expect(second.signal.aborted).toBe(false);
  await configService.setActiveServerById('a');
  const third = await configService.getActiveServerBinding();
  expect(first.signal.aborted).toBe(true);
  expect(second.signal.aborted).toBe(true);
  expect(third.server?.id).toBe('a');
  expect(third.signal.aborted).toBe(false);
});
