import AsyncStorage from '@react-native-async-storage/async-storage';
import { configStorage } from '@/storage/ConfigStorage';
import { configService } from '@/services/ConfigService';
import { STORAGE_KEYS } from '@/types/storage';
import { ConfigurationError } from '@/errors';
import { getAPIClient } from '@/services/ClientFactory';
import { SyncClipboardClient } from '@/api/clients/SyncClipboardClient';
import { historySyncTask } from '@/longRunningTask/HistorySyncTask';
import {
  getHistorySyncService,
  resetHistorySyncService,
} from '@/services/history/HistorySyncService';
import { LongRunningTaskCoordinator } from '@/longRunningTask/LongRunningTaskCoordinator';

jest.mock('@/storage/HistoryStorage', () => ({
  HistoryStorage: { getInstance: () => mockStorage },
}));
jest.mock('@/utils/clipboard/convert', () => ({
  toRemoteHistoryItem: jest.fn(),
}));
jest.mock('@/services/history/HistoryService', () => ({
  historyService: {
    addChangeCallback: jest.fn(),
    removeChangeCallback: jest.fn(),
  },
}));
jest.mock('@react-native-async-storage/async-storage', () => {
  const values = new Map<string, string>();
  return {
    getItem: async (key: string) => values.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      values.set(key, value);
    },
  };
});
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

const mockStorage = {
  getLastSyncTime: jest.fn().mockResolvedValue(null),
  setLastSyncTime: jest.fn().mockResolvedValue(undefined),
  getAllItemsIncludingDeleted: jest.fn().mockResolvedValue([]),
  getNeedSyncItems: jest.fn().mockResolvedValue([]),
  getLocalOnlyItems: jest.fn().mockResolvedValue([]),
  cleanupExpiredSoftDeletes: jest.fn().mockResolvedValue(0),
};
const mockQueue = {
  enqueue: jest.fn(),
  start: jest.fn(),
  stop: jest.fn().mockResolvedValue(undefined),
  setHistoryAPI: jest.fn(),
};
const mockGetConfig = jest.fn();
const mockAPI = {
  getHistoryCapabilities: async () => ({ historyTitle: false, historyTags: false }),
  queryRecords: jest.fn(),
  subscribeRemoteHistoryChanged: () => () => {},
};
let mockClient: SyncClipboardClient;
let mockNotifyClient: ((client: SyncClipboardClient) => void) | undefined;

async function selectServer(url: string) {
  await configService.setActiveServerById(url);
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

beforeEach(async () => {
  jest.clearAllMocks();
  mockStorage.getLastSyncTime.mockResolvedValue(null);
  mockStorage.setLastSyncTime.mockReset().mockResolvedValue(undefined);
  const servers = ['first', 'second', 'third', 'fourth', 'next'].map((name) => {
    const url = 'https://' + name + '.test';
    return { id: url, url, type: 'syncclipboard' };
  });
  await configService.importConfig(
    JSON.stringify({ servers, activeServerIndex: 0, enableHistorySync: true })
  );
  await configService.completeHistoryFullSync(new AbortController().signal);
  jest.spyOn(configService, 'getModule').mockImplementation(() => mockGetConfig());
  await selectServer('https://first.test');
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
    await selectServer('https://second.test');
    lookup.resolve(result === 'old' ? first : mockClient);
    await expect(initializing).resolves.toBe(true);
    await expect(service.ensureInitialized()).resolves.toBe(true);
    expect(mockQueue.setHistoryAPI).toHaveBeenCalledTimes(1);
    expect(mockQueue.setHistoryAPI.mock.lastCall?.[0]).toBe(mockClient);
    expect(mockStorage.setLastSyncTime).not.toHaveBeenCalled();
    expect(mockAPI.queryRecords).not.toHaveBeenCalled();
    await service.syncIncremental();
    expect(mockAPI.queryRecords.mock.calls[0][0]).not.toHaveProperty('modifiedAfter');
  }
);

test('a switch committed during the initial task settings read defers the full sync until requested', async () => {
  const settings = deferred<{ enableHistorySync: boolean }>();
  mockGetConfig.mockReturnValueOnce(settings.promise);
  const starting = historySyncTask.start();
  await selectServer('https://second.test');
  const ready = getHistorySyncService().waitUntilReady();
  settings.resolve({ enableHistorySync: true });
  await starting;
  await expect(ready).resolves.toBe(true);
  expect(mockQueue.start).toHaveBeenCalledTimes(1);
  expect(mockQueue.setHistoryAPI.mock.lastCall?.[0]).toBe(mockClient);
  expect(mockStorage.setLastSyncTime).not.toHaveBeenCalled();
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
  await selectServer('https://second.test');
  const syncing = getHistorySyncService().syncIncremental();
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
    await syncing;
    await flush();
  }
});

test('stopping during the cursor read prevents any later network request', async () => {
  await historySyncTask.start();
  const cursor = deferred<number | null>();
  const reading = deferred<void>();
  mockStorage.getLastSyncTime.mockImplementationOnce(() => {
    reading.resolve();
    return cursor.promise;
  });
  const syncing = getHistorySyncService().syncAll();
  await reading.promise;
  await historySyncTask.stop();
  cursor.resolve(null);
  await expect(syncing).resolves.toBe('cancelled');
  expect(mockAPI.queryRecords).not.toHaveBeenCalled();
});

test('冷启动绑定不会查询历史，历史页先全量，失败保留标记，成功后恢复增量', async () => {
  await selectServer('https://second.test');
  const saved = JSON.parse((await AsyncStorage.getItem(STORAGE_KEYS.CONFIG))!);
  expect(saved).toMatchObject({ activeServerIndex: 1, needsHistoryFullSync: true });
  mockStorage.getLastSyncTime.mockResolvedValue(100);
  await historySyncTask.start();
  const service = getHistorySyncService();
  expect(mockAPI.queryRecords).not.toHaveBeenCalled();
  mockAPI.queryRecords.mockRejectedValueOnce(new Error('offline'));
  await expect(service.syncIncremental()).rejects.toThrow('offline');
  expect((await configService.getConfig()).needsHistoryFullSync).toBe(true);
  await service.syncIncremental();
  expect(mockAPI.queryRecords.mock.calls[1][0]).not.toHaveProperty('modifiedAfter');
  expect(mockStorage.getAllItemsIncludingDeleted).toHaveBeenCalledTimes(1);
  expect((await configService.getConfig()).needsHistoryFullSync).toBe(false);
  await service.syncIncremental();
  expect(mockAPI.queryRecords.mock.lastCall?.[0]).toHaveProperty('modifiedAfter');
});

test.each(['import', 'settings'])(
  '%s 关闭历史同步并整理后，重新开启会忽略旧游标',
  async (source) => {
    const original = await configService.getConfig();
    if (source === 'import') {
      await configService.importConfig(JSON.stringify({ ...original, enableHistorySync: false }));
    } else {
      await configService.updateModule('history', { enableHistorySync: false });
    }
    await configService.completeHistoryReorganization(new AbortController().signal);
    await configService.updateModule('history', { enableHistorySync: true });
    mockStorage.getLastSyncTime.mockResolvedValue(100);
    await historySyncTask.start();
    await getHistorySyncService().syncIncremental();
    expect(mockAPI.queryRecords.mock.calls[0][0]).not.toHaveProperty('modifiedAfter');
    expect((await configService.getConfig()).needsHistoryFullSync).toBe(false);
  }
);

test('增量查询进行中，手动全量请求等待后重新查询全部历史', async () => {
  mockStorage.getLastSyncTime.mockResolvedValue(100);
  await historySyncTask.start();
  const service = getHistorySyncService();
  const network = deferred<[]>();
  mockAPI.queryRecords.mockReturnValueOnce(network.promise);
  const incremental = service.syncIncremental();
  await flush();
  expect(mockAPI.queryRecords.mock.calls[0][0]).toHaveProperty('modifiedAfter');
  const full = service.syncAll();
  await flush();
  expect(mockAPI.queryRecords).toHaveBeenCalledTimes(1);
  network.resolve([]);
  await incremental;
  await expect(full).resolves.toBe('completed');
  expect(mockAPI.queryRecords).toHaveBeenCalledTimes(2);
  expect(mockAPI.queryRecords.mock.calls[1][0]).not.toHaveProperty('modifiedAfter');
  expect(mockStorage.getAllItemsIncludingDeleted).toHaveBeenCalledTimes(1);
});

test('rapid server changes cancel the old request and sync only the latest server after it exits', async () => {
  await historySyncTask.start();
  const network = deferred<[]>();
  let signal!: AbortSignal;
  mockAPI.queryRecords.mockImplementationOnce((_options, value: AbortSignal) => {
    signal = value;
    return network.promise;
  });
  await selectServer('https://second.test');
  const previous = getHistorySyncService().syncIncremental();
  await flush();
  await selectServer('https://third.test');
  await flush();
  await selectServer('https://fourth.test');
  await flush();
  expect(signal.aborted).toBe(true);
  expect(mockAPI.queryRecords).toHaveBeenCalledTimes(1);
  const current = getHistorySyncService().syncIncremental();
  network.resolve([]);
  await Promise.all([previous, current]);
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
  await selectServer('https://second.test');
  await flush();
  await historySyncTask.stop();
  network.resolve([]);
  await syncing;
  await flush();
  expect(mockAPI.queryRecords).toHaveBeenCalledTimes(1);
  expect(mockStorage.getAllItemsIncludingDeleted).not.toHaveBeenCalled();
  expect(mockStorage.cleanupExpiredSoftDeletes).not.toHaveBeenCalled();
});

test('连续切服期间发起的同步直接等待最新绑定', async () => {
  await historySyncTask.start();
  const second = deferred<number | null>();
  const third = deferred<number | null>();
  mockStorage.getLastSyncTime
    .mockReturnValueOnce(second.promise)
    .mockReturnValueOnce(third.promise);
  await selectServer('https://second.test');
  const syncing = getHistorySyncService().syncAll();
  const settled = jest.fn();
  void syncing.then(settled, settled);
  try {
    await flush();
    await selectServer('https://third.test');
    await flush();
    expect(settled).not.toHaveBeenCalled();
    expect(mockAPI.queryRecords).not.toHaveBeenCalled();
    third.resolve(null);
    await expect(syncing).resolves.toBe('completed');
    expect(mockQueue.setHistoryAPI).toHaveBeenLastCalledWith(mockClient);
    expect(mockAPI.queryRecords).toHaveBeenCalledTimes(1);
  } finally {
    third.resolve(null);
    second.resolve(null);
  }
});

test('单个请求取消等待不会打断历史绑定或其他同步请求', async () => {
  const cursor = deferred<number | null>();
  mockStorage.getLastSyncTime.mockReturnValueOnce(cursor.promise);
  const starting = historySyncTask.start();
  const service = getHistorySyncService();
  const sync = service.syncAll();
  const controller = new AbortController();
  const cancelled = service.waitUntilReady(controller.signal);
  controller.abort();
  try {
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockQueue.start).not.toHaveBeenCalled();
  } finally {
    cursor.resolve(null);
    await starting;
  }
  await expect(sync).resolves.toBe('completed');
  expect(mockAPI.queryRecords).toHaveBeenCalledTimes(1);
});

test('绑定失败时等待者收到原始错误，下次请求共用一次重试', async () => {
  await historySyncTask.start();
  const binding = deferred<number | null>();
  mockStorage.getLastSyncTime.mockReturnValueOnce(binding.promise);
  await selectServer('https://next.test');
  const service = getHistorySyncService();
  const error = new Error('cursor read failed');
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
  const refresh = coordinator.refresh(true);
  const settled = jest.fn();
  void refresh.then(settled, settled);
  try {
    await flush();
    expect(settled).not.toHaveBeenCalled();
  } finally {
    cursor.resolve(null);
  }
  await expect(ready).resolves.toBe(true);
  await refresh;
  expect(mockQueue.start).toHaveBeenCalledTimes(1);
  await coordinator.stopAll();
});

test('停止服务会取消绑定等待，后续手动同步不会重启任务', async () => {
  await historySyncTask.start();
  const binding = deferred<number | null>();
  mockStorage.getLastSyncTime.mockReturnValueOnce(binding.promise);
  await selectServer('https://next.test');
  const cancelled = expect(getHistorySyncService().syncAll()).rejects.toMatchObject({
    name: 'AbortError',
  });
  try {
    await historySyncTask.stop();
    await cancelled;
    await expect(getHistorySyncService().syncAll()).resolves.toBe('unavailable');
    expect(mockQueue.start).toHaveBeenCalledTimes(1);
  } finally {
    binding.resolve(null);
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

test('重新开启同步时，历史页等待尚未返回的活动客户端', async () => {
  await configService.updateModule('history', { enableHistorySync: false });
  mockGetConfig.mockResolvedValueOnce({ enableHistorySync: false });
  await historySyncTask.start();
  const lookup = deferred<SyncClipboardClient>();
  jest.mocked(getAPIClient).mockReturnValueOnce(lookup.promise);
  await configService.updateModule('history', { enableHistorySync: true });
  const ready = getHistorySyncService().waitUntilReady();
  const settled = jest.fn();
  void ready.then(settled, settled);
  try {
    await flush();
    expect(settled).not.toHaveBeenCalled();
    expect(mockQueue.start).not.toHaveBeenCalled();
  } finally {
    lookup.resolve(mockClient);
  }
  await expect(ready).resolves.toBe(true);
  expect(mockQueue.start).toHaveBeenCalledTimes(1);
});

test('停止历史服务会立即结束待入队的请求', async () => {
  await historySyncTask.start();
  const binding = deferred<number | null>();
  mockStorage.getLastSyncTime.mockReturnValueOnce(binding.promise);
  await selectServer('https://next.test');
  const item = { type: 'Image', profileHash: 'abc', text: 'image' } as const;
  const pending = getHistorySyncService().enqueueTransfer('download', item);
  const cancelled = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await flush();
  await historySyncTask.stop();
  try {
    await cancelled;
    expect(mockQueue.enqueue).not.toHaveBeenCalled();
  } finally {
    binding.resolve(null);
  }
});

test('未启用同步或未选服务器时直接返回不可用', async () => {
  mockGetConfig.mockResolvedValueOnce({ enableHistorySync: false });
  await historySyncTask.start();
  await expect(getHistorySyncService().waitUntilReady()).resolves.toBe(false);
  expect(getAPIClient).not.toHaveBeenCalled();
  await historySyncTask.stop();
  jest
    .mocked(getAPIClient)
    .mockRejectedValueOnce(new ConfigurationError('No active server configured'));
  await historySyncTask.start();
  await expect(getHistorySyncService().waitUntilReady()).resolves.toBe(false);
});

test('已绑定的历史服务直接入队，无需请求运行时', async () => {
  await historySyncTask.start();
  const task = { profileId: 'Image-abc' };
  mockQueue.enqueue.mockReturnValueOnce({ task, reused: false });
  const item = { type: 'Image', text: 'demo', profileHash: 'abc' } as const;
  await expect(
    getHistorySyncService().enqueueTransfer('download', item, new AbortController().signal)
  ).resolves.toBe(true);
  expect(mockQueue.enqueue).toHaveBeenCalledWith('Image-abc', 'download', 'demo', undefined);
});

test('切服写入排队时旧同步不能清除标记，重命名不会触发全量', async () => {
  await selectServer('https://second.test');
  const controller = new AbortController();
  const unsubscribe = configService.subscribeActiveServerChange(() => controller.abort());
  try {
    const switching = configService.setActiveServer(0);
    const finishing = configService.completeHistoryFullSync(controller.signal);
    await Promise.all([switching, finishing]);
    expect((await configService.getConfig()).needsHistoryFullSync).toBe(true);
  } finally {
    unsubscribe();
  }
  await configService.completeHistoryFullSync(new AbortController().signal);
  await configService.updateServer(0, { name: 'renamed' });
  expect((await configService.getConfig()).needsHistoryFullSync).toBeFalsy();
});

test('同账号改密后沿用已保存的历史游标', async () => {
  await configService.updateServer(0, { username: 'alice', password: 'old' });
  await configService.completeHistoryFullSync(new AbortController().signal);
  await configService.updateServer(0, { password: 'changed' });
  mockStorage.getLastSyncTime.mockResolvedValue(100);
  await historySyncTask.start();
  await getHistorySyncService().syncIncremental();
  expect(mockAPI.queryRecords.mock.calls[0][0]).toHaveProperty(
    'modifiedAfter',
    new Date(100).toISOString()
  );
});

test('切换账号触发全量同步，随后改密保留待全量标记', async () => {
  await configService.updateServer(0, { username: 'bob' });
  expect((await configService.getConfig()).needsHistoryFullSync).toBe(true);
  await configService.updateServer(0, { password: 'changed' });
  expect((await configService.getConfig()).needsHistoryFullSync).toBe(true);
});

test('配置存储的普通写入不推导待全量标记，服务切服只写盘一次', async () => {
  const save = jest.spyOn(AsyncStorage, 'setItem');
  await configStorage.updateConfig({ activeServerIndex: 1 });
  expect((await configStorage.getConfig()).needsHistoryFullSync).toBe(false);
  save.mockClear();
  const update = jest.spyOn(configStorage, 'updateConfig');
  await configService.setActiveServer(0);
  expect(update).toHaveBeenCalledWith({
    activeServerIndex: 0,
    needsHistoryFullSync: true,
    needsHistoryReorganize: true,
  });
  expect(save).toHaveBeenCalledTimes(1);
  const stored = JSON.parse(save.mock.calls[0][1]);
  expect(stored).toMatchObject({ activeServerIndex: 0, needsHistoryFullSync: true });
  await configService.updateModule('appearance', { theme: 'dark' });
  expect((await configService.getConfig()).needsHistoryFullSync).toBe(true);
});

test('导入时按本机活动连接决定标记，写入失败保留原服务器与标记', async () => {
  const original = await configService.getConfig();
  const imported = { ...original, needsHistoryFullSync: true };
  await configService.importConfig(JSON.stringify(imported));
  expect((await configService.getConfig()).needsHistoryFullSync).toBe(false);
  const save = jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('disk full'));
  await expect(configService.setActiveServerById(original.servers[1].id!)).rejects.toThrow(
    'disk full'
  );
  expect(await configService.getConfig()).toMatchObject({
    activeServerIndex: 0,
    needsHistoryFullSync: false,
  });
  save.mockClear();
  await configService.importConfig(JSON.stringify({ ...original, activeServerIndex: 1 }));
  expect(save).toHaveBeenCalledTimes(1);
  expect((await configService.getConfig()).needsHistoryFullSync).toBe(true);
  await configService.setActiveServerById(null);
  expect((await configService.getConfig()).needsHistoryFullSync).toBeUndefined();
});
