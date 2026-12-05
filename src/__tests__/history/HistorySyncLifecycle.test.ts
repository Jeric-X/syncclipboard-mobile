import { trackRuntimeStartup } from '@/services/BackgroundRuntimeState';
import { ConfigurationError } from '@/errors';
import { getAPIClient } from '@/services/ClientFactory';
import { SyncClipboardClient } from '@/api/clients/SyncClipboardClient';
import { getReadyHistorySyncService } from '@/services/history/historySyncReadiness';
import { historySyncTask } from '@/longRunningTask/HistorySyncTask';
import {
  getHistorySyncService,
  resetHistorySyncService,
} from '@/services/history/HistorySyncService';
import { LongRunningTaskCoordinator } from '@/longRunningTask/LongRunningTaskCoordinator';
import type { ServerConfig } from '@/types/api';

jest.mock('@/storage/HistoryStorage', () => ({
  HistoryStorage: { getInstance: () => mockStorage },
}));
jest.mock('@/utils/clipboard/convert', () => ({ dtoToHistoryItem: jest.fn() }));
jest.mock('@/services/history/HistoryService', () => ({
  historyService: { addChangeCallback: jest.fn(), removeChangeCallback: jest.fn() },
}));
jest.mock('@/storage/ConfigStorage', () => ({
  configStorage: {
    getConfig: () => mockGetConfig(),
  },
}));
jest.mock('@/services/ConfigService', () => ({
  configService: {
    subscribe: jest.fn(() => () => {}),
    subscribeModule: jest.fn(() => () => {}),
    getModule: () => mockGetConfig(),
    getConfig: () => ({ enableHistorySync: true, servers: [mockServer], activeServerIndex: 0 }),
  },
}));
jest.mock('@/api/clients/SyncClipboardClient', () => ({ SyncClipboardClient: jest.fn() }));
jest.mock('@/services/ClientFactory', () => ({
  getAPIClient: jest.fn(async () => mockClient),
  subscribeActiveClientChange: (listener: (client: SyncClipboardClient) => void) => {
    mockNotifyClient = listener;
    return () => {
      mockNotifyClient = undefined;
    };
  },
}));
jest.mock('@/services/history/HistoryTransferQueue', () => ({
  getHistoryTransferQueue: () => mockQueue,
}));
jest.mock('@/services/ServiceRuntime', () => ({ requestServiceRuntime: async () => {} }));
jest.mock('@/longRunningTask/LongRunningTaskManager', () => ({
  longRunningTaskManager: { refresh: (...args: unknown[]) => mockRefresh(...args) },
}));
const mockRefresh = jest.fn();

const mockStorage = {
  getLastSyncTime: jest.fn().mockResolvedValue(null),
  setLastSyncTime: jest.fn().mockResolvedValue(undefined),
  getAllItemsIncludingDeleted: jest.fn().mockResolvedValue([]),
  getNeedSyncItems: jest.fn().mockResolvedValue([]),
  getLocalOnlyItems: jest.fn().mockResolvedValue([]),
  cleanupExpiredSoftDeletes: jest.fn().mockResolvedValue(0),
};
const mockQueue = {
  start: jest.fn(),
  stop: jest.fn().mockResolvedValue(undefined),
  setHistoryAPI: jest.fn(),
};
const mockGetConfig = jest.fn();
const mockAPI = { queryRecords: jest.fn(), subscribeRemoteHistoryChanged: () => () => {} };
let mockServer: ServerConfig;
let mockClient: SyncClipboardClient;
let mockNotifyClient: ((client: SyncClipboardClient) => void) | undefined;

function selectServer(url: string) {
  mockServer = { type: 'syncclipboard', url };
  mockClient = Object.assign(new SyncClipboardClient({ baseURL: url }), mockAPI);
  mockNotifyClient?.(mockClient);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
async function flush() {
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

beforeEach(() => {
  jest.clearAllMocks();
  mockStorage.getLastSyncTime.mockResolvedValue(null);
  mockStorage.setLastSyncTime.mockResolvedValue(undefined);
  selectServer('https://first.test');
  mockGetConfig.mockResolvedValue({ enableHistorySync: true });
  mockAPI.queryRecords.mockResolvedValue([]);
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

test('incremental sync waits for migrated storage and ignores a cursor reset since service initialization', async () => {
  mockStorage.getLastSyncTime.mockResolvedValue(100);
  await historySyncTask.start();
  const migration = deferred<number | null>();
  mockStorage.getLastSyncTime.mockReturnValueOnce(migration.promise);
  const syncing = getHistorySyncService().syncIncremental();
  await flush();
  expect(mockAPI.queryRecords).not.toHaveBeenCalled();
  migration.resolve(null);
  await syncing;
  expect(mockAPI.queryRecords.mock.calls[0][0]).not.toHaveProperty('modifiedAfter');
});

test('a failed final history/cursor commit fails sync and retains the previous cursor', async () => {
  mockStorage.getLastSyncTime.mockResolvedValue(100);
  await historySyncTask.start();
  mockStorage.setLastSyncTime.mockRejectedValueOnce(new Error('disk full'));
  await expect(getHistorySyncService().syncIncremental()).rejects.toThrow('disk full');
  expect(getHistorySyncService().getLastSyncTime()).toBe(100);
});

test.each(['old', 'new'])(
  'a switch notification wins when the initial read returns the %s client',
  async (result) => {
    const first = mockClient;
    mockStorage.getLastSyncTime.mockResolvedValue(100);
    const lookup = deferred<SyncClipboardClient>();
    jest.mocked(getAPIClient).mockReturnValueOnce(lookup.promise);
    const service = getHistorySyncService();
    const initializing = service.ensureInitialized();
    await flush();
    selectServer('https://second.test');
    lookup.resolve(result === 'old' ? first : mockClient);
    await expect(initializing).resolves.toBe(true);
    await expect(service.ensureInitialized()).resolves.toBe(true);
    expect(mockQueue.setHistoryAPI).toHaveBeenCalledTimes(1);
    expect(mockQueue.setHistoryAPI.mock.lastCall?.[0]).toBe(mockClient);
    expect(mockStorage.setLastSyncTime).toHaveBeenCalledWith(null, expect.anything());
    await flush();
    expect(mockAPI.queryRecords.mock.calls[0][0]).not.toHaveProperty('modifiedAfter');
  }
);

test('a switch committed during the initial task settings read resets the previous cursor', async () => {
  const settings = deferred<{ enableHistorySync: boolean }>();
  mockGetConfig.mockReturnValueOnce(settings.promise);
  const starting = historySyncTask.start();
  selectServer('https://second.test');
  const ready = getHistorySyncService().waitUntilReady();
  settings.resolve({ enableHistorySync: true });
  await starting;
  await expect(ready).resolves.toBe(true);
  expect(mockQueue.start).toHaveBeenCalledTimes(1);
  expect(mockQueue.setHistoryAPI.mock.lastCall?.[0]).toBe(mockClient);
  expect(mockStorage.setLastSyncTime).toHaveBeenCalledWith(null, expect.anything());
  await getHistorySyncService().syncAll();
});

test('failed history migration leaves sync uninitialized and a retry starts the transfer queue', async () => {
  const service = getHistorySyncService();
  mockStorage.getLastSyncTime.mockRejectedValueOnce(new Error('migration failed'));
  await expect(service.ensureInitialized()).rejects.toThrow('migration failed');
  expect(service.isInitialized()).toBe(false);
  expect(mockQueue.start).not.toHaveBeenCalled();
  await expect(service.ensureInitialized()).resolves.toBe(true);
  expect(mockQueue.start).toHaveBeenCalledTimes(1);
  expect(service.isInitialized()).toBe(true);
  expect(mockStorage.setLastSyncTime).not.toHaveBeenCalled();
});

test('destroy during migration prevents late initialization from restarting the transfer queue', async () => {
  const service = getHistorySyncService();
  const migration = deferred<number | null>();
  mockStorage.getLastSyncTime.mockReturnValueOnce(migration.promise);
  const initializing = service.ensureInitialized();
  await flush();
  await service.destroy();
  migration.resolve(null);
  await initializing;
  expect(service.isInitialized()).toBe(false);
  expect(mockQueue.start).not.toHaveBeenCalled();
});
afterEach(async () => {
  await historySyncTask.stop();
  await resetHistorySyncService();
  jest.restoreAllMocks();
});

test('configuration refresh returns while history network sync is pending, allowing stopAll to cancel it', async () => {
  const coordinator = new LongRunningTaskCoordinator(
    async () => ({ foreground: true, backgroundEnabled: true }),
    jest.fn()
  );
  coordinator.register(historySyncTask, true);
  await coordinator.startAll();
  const network = deferred<[]>();
  let signal!: AbortSignal;
  mockAPI.queryRecords.mockImplementationOnce((_options, value: AbortSignal) => {
    signal = value;
    return network.promise;
  });
  selectServer('https://second.test');
  let refreshed = false;
  const refresh = coordinator.refresh(true).then(() => {
    refreshed = true;
  });
  await flush();
  expect(signal).toBeDefined();
  const stopped = coordinator.stopAll();
  await flush();
  try {
    expect(refreshed).toBe(true);
    expect(historySyncTask.isRunning()).toBe(false);
    expect(signal.aborted).toBe(true);
  } finally {
    network.reject(new DOMException('Aborted', 'AbortError'));
    await refresh;
    await stopped;
    await flush();
  }
});

test('stopping during the cursor read prevents any later network request', async () => {
  await historySyncTask.start();
  const cursor = deferred<number | null>();
  mockStorage.getLastSyncTime.mockReturnValueOnce(cursor.promise);
  const syncing = getHistorySyncService().syncAll();
  await historySyncTask.stop();
  cursor.resolve(null);
  await expect(syncing).resolves.toBe('cancelled');
  expect(mockAPI.queryRecords).not.toHaveBeenCalled();
});

test('a switch notification starts sync and reports background failures', async () => {
  await historySyncTask.start();
  const error = new Error('offline');
  mockAPI.queryRecords.mockRejectedValueOnce(error);
  selectServer('https://second.test');
  await flush();
  expect(console.error).toHaveBeenCalledWith('[HistorySyncService] Sync failed:', error);
});

test('rapid server changes cancel the old request and sync only the latest server after it exits', async () => {
  await historySyncTask.start();
  const network = deferred<[]>();
  let signal!: AbortSignal;
  mockAPI.queryRecords.mockImplementationOnce((_options, value: AbortSignal) => {
    signal = value;
    return network.promise;
  });
  selectServer('https://second.test');
  await flush();
  selectServer('https://third.test');
  await flush();
  selectServer('https://fourth.test');
  await flush();
  expect(signal.aborted).toBe(true);
  expect(mockAPI.queryRecords).toHaveBeenCalledTimes(1);
  network.resolve([]);
  await flush();
  expect(mockAPI.queryRecords).toHaveBeenCalledTimes(2);
  expect(mockQueue.setHistoryAPI.mock.calls.map(([api]) => api)).toEqual([
    expect.any(SyncClipboardClient),
    null,
    expect.any(SyncClipboardClient),
    null,
    expect.any(SyncClipboardClient),
    null,
    expect.any(SyncClipboardClient),
  ]);
  expect(mockStorage.cleanupExpiredSoftDeletes).toHaveBeenCalledTimes(1);
});

test('stop discards a pending replacement sync and ignores a late response from the old request', async () => {
  await historySyncTask.start();
  const network = deferred<[]>();
  mockAPI.queryRecords.mockReturnValueOnce(network.promise);
  const syncing = getHistorySyncService().syncAll();
  await flush();
  selectServer('https://second.test');
  await flush();
  await historySyncTask.stop();
  network.resolve([]);
  await syncing;
  await flush();
  expect(mockAPI.queryRecords).toHaveBeenCalledTimes(1);
  expect(mockStorage.getAllItemsIncludingDeleted).not.toHaveBeenCalled();
  expect(mockStorage.cleanupExpiredSoftDeletes).not.toHaveBeenCalled();
});

test('history-page retry recovers sync through the coordinator after storage startup failed', async () => {
  const coordinator = new LongRunningTaskCoordinator(
    async () => ({ foreground: true, backgroundEnabled: true }),
    jest.fn()
  );
  coordinator.register(historySyncTask, true);
  mockRefresh.mockImplementation((changed: boolean) => coordinator.refresh(changed));
  mockStorage.getLastSyncTime.mockRejectedValueOnce(new Error('temporary storage failure'));
  await coordinator.startAll();
  expect(getHistorySyncService().isInitialized()).toBe(false);
  expect(mockQueue.start).not.toHaveBeenCalled();
  await expect(getReadyHistorySyncService()).resolves.toBe(getHistorySyncService());
  expect(mockRefresh).toHaveBeenCalledWith(true);
  expect(mockQueue.start).toHaveBeenCalledTimes(1);
  await coordinator.stopAll();
});

test('连续切服期间发起的同步直接等待最新绑定', async () => {
  await historySyncTask.start();
  const second = deferred<void>();
  const third = deferred<void>();
  mockStorage.setLastSyncTime
    .mockReturnValueOnce(second.promise)
    .mockReturnValueOnce(third.promise);
  selectServer('https://second.test');
  const syncing = getHistorySyncService().syncAll();
  const settled = jest.fn();
  void syncing.then(settled, settled);
  try {
    await flush();
    selectServer('https://third.test');
    await flush();
    expect(settled).not.toHaveBeenCalled();
    expect(mockAPI.queryRecords).not.toHaveBeenCalled();
    third.resolve();
    await expect(syncing).resolves.toBe('completed');
    expect(mockQueue.setHistoryAPI).toHaveBeenLastCalledWith(mockClient);
    expect(mockAPI.queryRecords).toHaveBeenCalledTimes(1);
  } finally {
    third.resolve();
    second.resolve();
  }
});

test('运行时启动期间手动同步等待历史绑定，其余任务可以继续启动', async () => {
  const gate = deferred<void>();
  const remaining = deferred<void>();
  const startup = trackRuntimeStartup(
    gate.promise.then(async () => {
      await historySyncTask.start();
      await remaining.promise;
    })
  );
  const service = getHistorySyncService();
  const sync = service.syncAll();
  const controller = new AbortController();
  const cancelled = service.waitUntilReady(controller.signal);
  controller.abort();
  try {
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockQueue.start).not.toHaveBeenCalled();
    expect(mockAPI.queryRecords).not.toHaveBeenCalled();
    gate.resolve();
    await expect(sync).resolves.toBe('completed');
    expect(mockAPI.queryRecords).toHaveBeenCalledTimes(1);
  } finally {
    gate.resolve();
    remaining.resolve();
    await startup;
  }
});

test('绑定失败时等待者收到原始错误，下次请求共用一次重试', async () => {
  await historySyncTask.start();
  const binding = deferred<void>();
  mockStorage.setLastSyncTime.mockReturnValueOnce(binding.promise);
  selectServer('https://next.test');
  const service = getHistorySyncService();
  const error = new Error('cursor write failed');
  const full = expect(service.syncAll()).rejects.toBe(error);
  const incremental = expect(service.syncIncremental()).rejects.toBe(error);
  await flush();
  binding.reject(error);
  await Promise.all([full, incremental]);
  await expect(Promise.all([service.waitUntilReady(), service.waitUntilReady()])).resolves.toEqual([
    true,
    true,
  ]);
  expect(mockQueue.start).toHaveBeenCalledTimes(2);
});

test('历史服务重试绑定时，任务协调器等待同一次初始化', async () => {
  const coordinator = new LongRunningTaskCoordinator(
    async () => ({ foreground: true, backgroundEnabled: true }),
    jest.fn()
  );
  coordinator.register(historySyncTask, true);
  mockStorage.getLastSyncTime.mockRejectedValueOnce(new Error('migration failed'));
  await coordinator.startAll();
  const cursor = deferred<number | null>();
  mockStorage.getLastSyncTime.mockReturnValueOnce(cursor.promise);
  const ready = getHistorySyncService().waitUntilReady();
  mockRefresh.mockImplementation((changed: boolean) => coordinator.refresh(changed));
  const legacy = getReadyHistorySyncService();
  const settled = jest.fn();
  void legacy.then(settled, settled);
  try {
    await flush();
    expect(settled).not.toHaveBeenCalled();
  } finally {
    cursor.resolve(null);
  }
  await expect(ready).resolves.toBe(true);
  await expect(legacy).resolves.toBe(getHistorySyncService());
  expect(mockQueue.start).toHaveBeenCalledTimes(1);
  await coordinator.stopAll();
});

test('停止服务会取消绑定等待，后续手动同步不会重启任务', async () => {
  await historySyncTask.start();
  const binding = deferred<void>();
  mockStorage.setLastSyncTime.mockReturnValueOnce(binding.promise);
  selectServer('https://next.test');
  const cancelled = expect(getHistorySyncService().syncAll()).rejects.toMatchObject({
    name: 'AbortError',
  });
  try {
    await historySyncTask.stop();
    await cancelled;
    await expect(getHistorySyncService().syncAll()).resolves.toBe('unavailable');
    expect(mockQueue.start).toHaveBeenCalledTimes(1);
  } finally {
    binding.resolve();
  }
});

test('关闭历史同步或没有活动服务器时手动同步返回不可用', async () => {
  mockGetConfig.mockResolvedValueOnce({ enableHistorySync: false });
  await historySyncTask.start();
  await expect(getHistorySyncService().syncAll()).resolves.toBe('unavailable');
  expect(getAPIClient).not.toHaveBeenCalled();
  await historySyncTask.stop();
  jest
    .mocked(getAPIClient)
    .mockRejectedValueOnce(new ConfigurationError('No active server configured'));
  await historySyncTask.start();
  await expect(getHistorySyncService().syncAll()).resolves.toBe('unavailable');
  expect(mockQueue.start).not.toHaveBeenCalled();
});

test('运行时在历史任务启动前失败，等待中的同步收到启动错误', async () => {
  const startup = deferred<void>();
  trackRuntimeStartup(startup.promise);
  const error = new Error('runtime configuration unavailable');
  const failed = expect(getHistorySyncService().syncAll()).rejects.toBe(error);
  startup.reject(error);
  await failed;
  expect(mockQueue.start).not.toHaveBeenCalled();
});
