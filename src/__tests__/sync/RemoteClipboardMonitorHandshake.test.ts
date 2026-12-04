import { HubConnectionBuilder } from '@microsoft/signalr';
import { getAPIClient } from '../../services/ClientFactory';
import { configService } from '../../services/ConfigService';
import { remoteClipboardMonitor } from '../../services/sync/RemoteClipboardMonitor';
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
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(remoteClipboardMonitor.refresh).not.toHaveBeenCalled();

    await remoteClipboardMonitor.disconnect();
    await configService.setActiveServerById('b');
    hub = makeHub();
    await remoteClipboardMonitor.connect();
    expect(remoteClipboardMonitor.refresh).toHaveBeenCalledTimes(1);
    oldHub.onreconnected.mock.calls[0][0]();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(remoteClipboardMonitor.refresh).toHaveBeenCalledTimes(1);
    hub.onreconnected.mock.calls[0][0]();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(remoteClipboardMonitor.refresh).toHaveBeenCalledTimes(2);
  });
  it('握手后等待 HTTP 客户端时切服，旧握手不发出读取请求', async () => {
    jest.mocked(remoteClipboardMonitor.refresh).mockRestore();
    let release!: () => void;
    const waitForClient = new Promise<void>((resolve) => {
      release = resolve;
    });
    let notifyLookup!: () => void;
    const lookup = new Promise<void>((resolve) => {
      notifyLookup = resolve;
    });
    const getClipboard = jest.fn();
    jest.mocked(getAPIClient).mockImplementationOnce(async () => {
      notifyLookup();
      await waitForClient;
      return { getClipboard } as unknown as Awaited<ReturnType<typeof getAPIClient>>;
    });
    const connection = remoteClipboardMonitor.connect();
    await lookup;
    await configService.setActiveServerById('b');
    release();
    await connection;
    expect(getClipboard).not.toHaveBeenCalled();
  });

  it('重连复用手动读取时切服，旧内容不会发布', async () => {
    await remoteClipboardMonitor.connect();
    jest.mocked(remoteClipboardMonitor.refresh).mockRestore();
    let release!: (profile: unknown) => void;
    const getClipboard = jest.fn(
      () =>
        new Promise((resolve) => {
          release = resolve;
        })
    );
    jest.mocked(getAPIClient).mockResolvedValue({ getClipboard } as never);
    const received = jest.fn();
    remoteClipboardMonitor.addCallback(received);
    try {
      const manualRead = remoteClipboardMonitor.refresh();
      await new Promise<void>((resolve) => setImmediate(resolve));
      hub.onreconnected.mock.calls[0][0]();
      await new Promise<void>((resolve) => setImmediate(resolve));
      await configService.setActiveServerById('b');
      release({ type: 'Text', text: 'old' });
      await manualRead;
      expect(received).not.toHaveBeenCalled();
      expect(getClipboard).toHaveBeenCalledTimes(1);
    } finally {
      remoteClipboardMonitor.removeCallback(received);
    }
  });

  it('握手拉取途中切走又切回，复用连接重试当前 A', async () => {
    jest.mocked(remoteClipboardMonitor.refresh).mockRestore();
    let release!: (profile: unknown) => void;
    const getClipboard = jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          })
      )
      .mockResolvedValue({ type: 'Text', text: 'new' });
    jest.mocked(getAPIClient).mockResolvedValue({ getClipboard } as never);
    const received = jest.fn();
    remoteClipboardMonitor.addCallback(received);
    try {
      const connection = remoteClipboardMonitor.connect();
      await new Promise<void>((resolve) => setImmediate(resolve));
      await configService.setActiveServerById('b');
      await configService.setActiveServerById('a');
      release({ type: 'Text', text: 'old' });
      await connection;
      expect(getClipboard).toHaveBeenCalledTimes(2);
      expect(received.mock.calls.map(([content]) => content.text)).toEqual(['new']);
    } finally {
      remoteClipboardMonitor.removeCallback(received);
    }
  });

  it('快速切回 A，已有 A 连接重连后可以重新拉取', async () => {
    await remoteClipboardMonitor.connect();
    const refresh = jest.mocked(remoteClipboardMonitor.refresh);
    const first = refresh.mock.calls[0][0]!;
    await configService.updateModule('sync', { autoSync: false });
    await configService.updateServer(1, { username: 'unused' });
    expect(first.aborted).toBe(false);
    await configService.setActiveServerById('b');
    await configService.setActiveServerById('a');
    expect(first.aborted).toBe(true);
    hub.onreconnected.mock.calls[0][0]();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(refresh.mock.calls[1][0]?.aborted).toBe(false);
  });
});
