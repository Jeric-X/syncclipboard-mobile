import { configService } from '../services/ConfigService';
import { historyService } from '../services/history/HistoryService';
import { createHistoryItem, HistorySyncStatus } from '../types/clipboard';
import {
  waitForHistoryTransfer,
  getReadyHistorySyncService,
} from '../services/history/historySyncReadiness';
import { historySyncTask } from '../longRunningTask/HistorySyncTask';
import {
  getHistorySyncService,
  resetHistorySyncService,
  onHistoryDownloadsReady,
} from '../services/history/HistorySyncService';
import { LongRunningTaskCoordinator } from '../longRunningTask/LongRunningTaskCoordinator';
import type { ServerConfig } from '../types/api';

jest.mock('../storage/HistoryStorage', () => ({
  HistoryStorage: { getInstance: () => mockStorage },
}));
jest.mock('../utils/clipboard/convert', () => ({
  dtoToHistoryItem: jest.fn(),
  historyItemToDto: jest.fn(),
}));
jest.mock('../services/history/HistoryService', () => ({
  historyService: { addChangeCallback: jest.fn(), removeChangeCallback: jest.fn() },
}));
jest.mock('../storage/ConfigStorage', () => ({
  configStorage: { getConfig: () => mockGetConfig() },
}));
jest.mock('../services/ConfigService', () => ({
  configService: {
    subscribe: jest.fn(() => jest.fn()),
    getActiveServer: () => mockServer,
    getConfig: () => ({ enableHistorySync: true, servers: [mockServer], activeServerIndex: 0 }),
  },
}));
jest.mock('../api/history/HistoryAPIFactory', () => ({
  createHistoryAPI: (server: ServerConfig) =>
    server.type === 'syncclipboard'
      ? {
          ...mockAPI,
          updateRecord: server.url === 'https://first.test' ? mockUpdateA : mockUpdateB,
          uploadRecord: server.url === 'https://first.test' ? mockUploadA : mockUploadB,
        }
      : null,
}));
jest.mock('../services/history/HistoryTransferQueue', () => ({
  getHistoryTransferQueue: () => mockQueue,
}));
jest.mock('signalr-client', () => ({
  getSignalRClient: () => ({
    onRemoteHistoryChanged: jest.fn(),
    offRemoteHistoryChanged: jest.fn(),
  }),
}));

jest.mock('../services/ServiceRuntime', () => ({ requestServiceRuntime: async () => {} }));
jest.mock('../longRunningTask/LongRunningTaskManager', () => ({
  longRunningTaskManager: { refresh: (...args: unknown[]) => mockRefresh(...args) },
}));
const mockRefresh = jest.fn();

const mockStorage = {
  getItem: jest.fn(),
  cleanupByCount: jest.fn(),
  updateItem: jest.fn(),
  getLastSyncTime: jest.fn().mockResolvedValue(null),
  setLastSyncTime: jest.fn().mockResolvedValue(undefined),
  getAllItemsIncludingDeleted: jest.fn().mockResolvedValue([]),
  getNeedSyncItems: jest.fn().mockResolvedValue([]),
  getLocalOnlyItems: jest.fn().mockResolvedValue([]),
  cleanupExpiredSoftDeletes: jest.fn().mockResolvedValue(0),
};
const mockQueue = { start: jest.fn(), stop: jest.fn(), setHistoryAPI: jest.fn() };
const mockGetConfig = jest.fn();
const mockUpdateA = jest.fn();
const mockUpdateB = jest.fn();
const mockUploadA = jest.fn();
const mockUploadB = jest.fn();
const mockAPI = { queryRecords: jest.fn() };
let mockServer: ServerConfig;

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
  mockServer = { type: 'syncclipboard', url: 'https://first.test' };
  mockGetConfig.mockImplementation(async () => ({
    enableHistorySync: true,
    servers: [mockServer],
    activeServerIndex: 0,
  }));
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

test('failed history migration leaves sync uninitialized and a retry starts the transfer queue', async () => {
  const service = getHistorySyncService();
  mockStorage.getLastSyncTime.mockRejectedValueOnce(new Error('migration failed'));
  await expect(service.ensureInitialized(mockServer)).rejects.toThrow('migration failed');
  expect(service.isInitialized()).toBe(false);
  expect(mockQueue.start).not.toHaveBeenCalled();
  await expect(service.ensureInitialized(mockServer)).resolves.toBe(true);
  expect(mockQueue.start).toHaveBeenCalledTimes(1);
  expect(service.isInitialized()).toBe(true);
});

test('destroy during migration prevents late initialization from restarting the transfer queue', async () => {
  const service = getHistorySyncService();
  const migration = deferred<number | null>();
  mockStorage.getLastSyncTime.mockReturnValueOnce(migration.promise);
  const initializing = service.ensureInitialized(mockServer);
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
  mockServer = { ...mockServer, url: 'https://second.test' };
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

test('stopping during the async sync-enabled check prevents any later network request', async () => {
  await historySyncTask.start();
  const config = deferred<{
    enableHistorySync: boolean;
    servers: ServerConfig[];
    activeServerIndex: number;
  }>();
  mockGetConfig.mockReturnValueOnce(config.promise);
  const syncing = getHistorySyncService().syncAll();
  await historySyncTask.stop();
  config.resolve({ enableHistorySync: true, servers: [mockServer], activeServerIndex: 0 });
  await syncing;
  expect(mockAPI.queryRecords).not.toHaveBeenCalled();
});

test('background switch sync failures are reported without rejecting configuration refresh', async () => {
  await historySyncTask.start();
  const error = new Error('offline');
  mockAPI.queryRecords.mockRejectedValueOnce(error);
  mockServer = { ...mockServer, url: 'https://second.test' };
  await expect(historySyncTask.onConfigChanged()).resolves.toBeUndefined();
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
  mockServer = { ...mockServer, url: 'https://second.test' };
  await historySyncTask.onConfigChanged();
  await flush();
  mockServer = { ...mockServer, url: 'https://third.test' };
  await historySyncTask.onConfigChanged();
  mockServer = { ...mockServer, url: 'https://fourth.test' };
  await historySyncTask.onConfigChanged();
  expect(signal.aborted).toBe(true);
  expect(mockAPI.queryRecords).toHaveBeenCalledTimes(1);
  network.resolve([]);
  await flush();
  expect(mockAPI.queryRecords).toHaveBeenCalledTimes(2);
  expect(mockQueue.setHistoryAPI.mock.calls.filter(([api]) => api)).toHaveLength(4);
  expect(mockStorage.cleanupExpiredSoftDeletes).toHaveBeenCalledTimes(1);
});

test('stop discards a pending replacement sync and ignores a late response from the old request', async () => {
  await historySyncTask.start();
  const network = deferred<[]>();
  mockAPI.queryRecords.mockReturnValueOnce(network.promise);
  const syncing = getHistorySyncService().syncAll();
  await flush();
  mockServer = { ...mockServer, url: 'https://second.test' };
  await historySyncTask.onConfigChanged();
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

test('a transfer for B waits while switching from A is saving the cursor', async () => {
  const coordinator = new LongRunningTaskCoordinator(
    async () => ({ foreground: true, backgroundEnabled: true }),
    jest.fn()
  );
  coordinator.register(historySyncTask, true);
  mockRefresh.mockImplementation((changed: boolean) => coordinator.refresh(changed));
  await coordinator.startAll();
  const cursor = deferred<void>();
  mockStorage.setLastSyncTime.mockReturnValueOnce(cursor.promise);
  mockServer = { ...mockServer, url: 'https://second.test' };
  const switching = coordinator.refresh(true);
  await flush();
  const transfer = waitForHistoryTransfer(mockServer).then(({ api }) =>
    api.uploadRecord(
      {
        hash: 'new',
        type: 'File',
        text: 'new',
        hasData: true,
      },
      'file:///new'
    )
  );
  await flush();
  try {
    expect(mockUploadA).not.toHaveBeenCalled();
    expect(mockUploadB).not.toHaveBeenCalled();
  } finally {
    cursor.resolve();
    await switching;
    await transfer;
    await coordinator.stopAll();
  }
  expect(mockUploadA).not.toHaveBeenCalled();
  expect(mockUploadB).toHaveBeenCalledTimes(1);
});

test.each(['webdav', 's3'] as const)(
  'switching to %s detaches the old history service',
  async (type) => {
    await historySyncTask.start();
    const previous = getHistorySyncService();
    const onLocalChange = jest.mocked(historyService.addChangeCallback).mock.calls[0][0];
    const item = createHistoryItem({
      profileHash: 'new',
      type: 'Text',
      hasData: false,
      text: 'new',
      timestamp: 1,
    });
    mockStorage.getItem.mockResolvedValue(item);
    mockUploadA.mockResolvedValue({ version: 1 });
    await onLocalChange([item], 'add');
    expect(mockUploadA).toHaveBeenCalledTimes(1);
    mockUploadA.mockClear();
    mockServer = { ...mockServer, type };
    await onLocalChange([item], 'add');
    expect(mockUploadA).not.toHaveBeenCalled();
    await historySyncTask.onConfigChanged();
    expect(previous.isInitialized()).toBe(false);
    expect(historyService.removeChangeCallback).toHaveBeenCalledWith(onLocalChange);
    expect(mockQueue.stop).toHaveBeenCalled();
    expect(mockStorage.setLastSyncTime).toHaveBeenCalledWith(null);
    mockServer = { type: 'syncclipboard', url: 'https://second.test' };
    await historySyncTask.onConfigChanged();
    await flush();
    expect(mockStorage.getAllItemsIncludingDeleted).toHaveBeenCalled();
    expect(mockAPI.queryRecords.mock.calls[0][0]).not.toHaveProperty('modifiedAfter');
  }
);

test('changing only credentials replaces the API bound to the account', async () => {
  await historySyncTask.start();
  const service = getHistorySyncService();
  const oldServer = mockServer;
  const oldAPI = service.getBoundAPI(oldServer);
  mockServer = { ...oldServer, password: 'new password' };
  await historySyncTask.onConfigChanged();
  expect(service.getBoundAPI(oldServer)).toBeNull();
  expect(service.getBoundAPI(mockServer)).toBeTruthy();
  expect(service.getBoundAPI(mockServer)).not.toBe(oldAPI);
});

test('本地历史变更在切服后送达时由当前服务器同步', async () => {
  await historySyncTask.start();
  const onLocalChange = jest.mocked(historyService.addChangeCallback).mock.calls[0][0];
  const item = createHistoryItem({
    profileHash: 'same-content',
    type: 'Text',
    text: 'same content',
    hasData: false,
    timestamp: 1,
    syncStatus: HistorySyncStatus.NeedSync,
  });
  mockServer = { ...mockServer, url: 'https://second.test' };
  await historySyncTask.onConfigChanged();
  mockStorage.getItem.mockResolvedValue(item);
  mockUpdateB.mockResolvedValueOnce({ version: 2 });

  await onLocalChange([item], 'update');

  expect(mockUpdateA).not.toHaveBeenCalled();
  expect(mockUpdateB).toHaveBeenCalledWith(
    'Text',
    item.profileHash,
    expect.objectContaining({ version: item.version }),
    getHistorySyncService().bindingSignal
  );
});

test('切服全量核对期间的本地通知等核对结束后使用最新记录', async () => {
  await historySyncTask.start();
  const notify = jest.mocked(historyService.addChangeCallback).mock.calls[0][0];
  const network = deferred<[]>();
  mockAPI.queryRecords.mockReturnValueOnce(network.promise);
  mockServer = { ...mockServer, url: 'https://second.test' };
  await historySyncTask.onConfigChanged();
  await flush();
  const before = createHistoryItem({
    type: 'Text',
    profileHash: 'edit',
    hasData: false,
    text: 'hi',
    timestamp: 1,
    starred: false,
    syncStatus: HistorySyncStatus.NeedSync,
  });
  mockStorage.getItem.mockResolvedValue({ ...before, starred: true, version: 2 });
  mockUpdateB.mockResolvedValue({ version: 3 });
  const processing = notify([before], 'update');
  await flush();
  try {
    expect(mockUpdateB).not.toHaveBeenCalled();
  } finally {
    network.resolve([]);
    await processing;
  }
  expect(mockUpdateB).toHaveBeenCalledTimes(1);
  expect(mockUpdateB).toHaveBeenCalledWith(
    'Text',
    'edit',
    expect.objectContaining({ starred: true, version: 2 }),
    getHistorySyncService().bindingSignal
  );
});

test('download readiness survives failed initialization and only notifies after reconciliation', async () => {
  const listener = jest.fn();
  const unsubscribe = onHistoryDownloadsReady(listener);
  try {
    mockStorage.getLastSyncTime.mockRejectedValueOnce(new Error('migration'));
    await expect(getHistorySyncService().ensureInitialized(mockServer)).rejects.toThrow(
      'migration'
    );
    await resetHistorySyncService();
    const replacement = getHistorySyncService();
    await replacement.ensureInitialized(mockServer);
    expect(listener).not.toHaveBeenCalled();
    await replacement.syncIncremental();
    expect(listener.mock.calls).toEqual([[replacement]]);
    unsubscribe();
    await replacement.syncAll();
    expect(listener).toHaveBeenCalledTimes(1);
  } finally {
    unsubscribe();
  }
});

test('配置切服立即取消旧的历史绑定，无需等任务协调器重新运行', async () => {
  const service = getHistorySyncService();
  await service.ensureInitialized(mockServer);
  const old = service.bindingSignal;
  const changed = jest.mocked(configService.subscribe).mock.lastCall![0];
  const next = { ...mockServer, id: 'new', url: 'https://new.test' };
  changed({ servers: [next], activeServerIndex: 0, enableHistorySync: true } as never);
  expect(old.aborted).toBe(true);
  expect(service.getBoundAPI(mockServer)).toBeNull();
  expect(mockQueue.setHistoryAPI).toHaveBeenLastCalledWith(null);
});
