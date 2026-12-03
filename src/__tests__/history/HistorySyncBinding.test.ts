import { HistorySyncService } from '@/services/history/HistorySyncService';
import { historyService } from '@/services/history/HistoryService';
import { configService } from '@/services/ConfigService';
import { HistoryDatabase } from '@/storage/HistoryDatabase';
import { HistoryStorage } from '@/storage/HistoryStorage';
import { createHistoryItem, HistorySyncStatus } from '@/types/clipboard';
import { RecordNotFoundError, SyncConflictError } from '@/errors';
import type { ServerConfig } from '@/types/api';
import type { HistoryRecordDto } from '@/types/history';
import { createHistorySqlite } from '../../../test/helpers/historySqlite';

jest.mock('expo-modules-core', () => ({ requireNativeModule: jest.fn() }));
jest.mock('@/api/history/HistoryAPIFactory', () => ({
  createHistoryAPI: (server: ServerConfig) =>
    server.type === 'syncclipboard' ? mockApis.get(server.url) : null,
}));
jest.mock('@/services/history/HistoryService', () => ({
  historyService: { addChangeCallback: jest.fn(), removeChangeCallback: jest.fn() },
}));
jest.mock('@/services/history/HistoryTransferQueue', () => ({
  getHistoryTransferQueue: () => ({
    start: jest.fn(),
    stop: jest.fn(),
    setHistoryAPI: mockSetHistoryAPI,
  }),
}));
jest.mock('@/storage/ConfigStorage', () => ({
  configStorage: { getConfig: () => mockGetConfig(), setActiveServerById: jest.fn() },
}));
jest.mock('@/utils/fileStorage', () => ({
  deleteHistoryFileDir: jest.fn(),
  initFileStorage: jest.fn(),
  HISTORY_BASE_DIR: { exists: false },
}));
jest.mock('signalr-client', () => ({
  getSignalRClient: () => ({
    onRemoteHistoryChanged: mockOnRemote,
    offRemoteHistoryChanged: jest.fn(),
  }),
}));

function api() {
  return {
    queryRecords: jest.fn().mockResolvedValue([]),
    updateRecord: jest.fn().mockResolvedValue({ version: 12 }),
    uploadRecord: jest.fn().mockResolvedValue({ version: 12 }),
  };
}
const a: ServerConfig = { type: 'syncclipboard', url: 'https://a.test' };
const b: ServerConfig = { type: 'syncclipboard', url: 'https://b.test' };
const mockApis = new Map([
  [a.url, api()],
  [b.url, api()],
]);
const mockSetHistoryAPI = jest.fn();
const oldAPI = mockApis.get(a.url)!;
const newAPI = mockApis.get(b.url)!;
const mockGetConfig = jest.fn();
const mockOnRemote = jest.fn();
let active: ServerConfig;
let database: HistoryDatabase;
let storage: HistoryStorage;
let service: HistorySyncService;
const config = () => ({
  servers: [active],
  activeServerIndex: 0,
  enableHistorySync: true,
  maxHistoryItems: 0,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

beforeEach(async () => {
  jest.clearAllMocks();
  active = a;
  mockGetConfig.mockImplementation(async () => config());
  const { connection } = await createHistorySqlite();
  database = new HistoryDatabase(
    async () => connection,
    async () => []
  );
  storage = new HistoryStorage(database);
  jest.spyOn(HistoryStorage, 'getInstance').mockReturnValue(storage);
  jest.spyOn(storage, 'cleanupOrphanedData').mockResolvedValue(0);
  jest.spyOn(console, 'log').mockImplementation(() => {});
  service = new HistorySyncService();
  await service.ensureInitialized(a);
});
afterEach(async () => {
  await service.destroy();
  jest.restoreAllMocks();
});

function changeCallback() {
  return jest.mocked(historyService.addChangeCallback).mock.calls.at(-1)![0];
}

function pendingItem() {
  return createHistoryItem({
    type: 'Text',
    text: 'sample',
    hasData: false,
    profileHash: 'sample',
    timestamp: 100,
    version: 10,
    syncStatus: HistorySyncStatus.NeedSync,
    starred: true,
  });
}

test.each(['webdav', 's3'] as const)(
  'switching to %s detaches a callback already waiting on config',
  async (type) => {
    const item = await storage.addItem(pendingItem());
    const callback = changeCallback();
    const waiting = deferred<ReturnType<typeof config>>();
    mockGetConfig.mockReturnValueOnce(waiting.promise);
    const running = callback([item], 'update');
    active = { type, url: 'https://storage.test' };
    await service.ensureInitialized(active);
    waiting.resolve(config());
    await running;
    expect(service.isInitialized()).toBe(false);
    expect(historyService.removeChangeCallback).toHaveBeenCalledWith(callback);
    expect(oldAPI.updateRecord).not.toHaveBeenCalled();
  }
);

test.each(['success', '404', '409'] as const)(
  'late %s leaves a newer edit pending',
  async (result) => {
    const item = await storage.addItem(pendingItem());
    const started = deferred<void>();
    const response = deferred<HistoryRecordDto>();
    oldAPI.updateRecord.mockImplementationOnce(() => {
      started.resolve();
      return response.promise;
    });
    const running = changeCallback()([item], 'update');
    await started.promise;
    await storage.togglePin(item.profileHash);
    const reply: HistoryRecordDto = {
      hash: item.profileHash,
      type: item.type,
      version: 10,
      pinned: false,
    };
    if (result === 'success') {
      response.resolve(reply);
    } else {
      response.reject(
        result === '404'
          ? new RecordNotFoundError(item.profileHash)
          : new SyncConflictError('conflict', reply)
      );
    }
    await running;
    expect(await storage.getItem(item.profileHash)).toMatchObject({
      pinned: true,
      version: 11,
      syncStatus: HistorySyncStatus.NeedSync,
    });
  }
);

test('a committed edit can sync to B while the request to A is still returning', async () => {
  const item = await storage.addItem(pendingItem());
  const started = deferred<void>();
  const response = deferred<HistoryRecordDto>();
  oldAPI.updateRecord.mockImplementationOnce(() => {
    started.resolve();
    return response.promise;
  });
  const running = changeCallback()([item], 'update');
  await started.promise;
  active = b;
  await service.ensureInitialized(b);
  await service.syncAll();
  expect(newAPI.updateRecord).toHaveBeenCalled();
  response.resolve({ hash: item.profileHash, type: item.type, version: 99 });
  await running;
  expect(await storage.getItem(item.profileHash)).toMatchObject({
    version: 12,
    syncStatus: HistorySyncStatus.Synced,
  });
});

test('publishing a new account cancels the old request before the lifecycle refresh', async () => {
  const item = await storage.addItem(pendingItem());
  const started = deferred<AbortSignal>();
  const response = deferred<HistoryRecordDto>();
  oldAPI.updateRecord.mockImplementationOnce((_type, _hash, _dto, signal: AbortSignal) => {
    started.resolve(signal);
    return response.promise;
  });
  const callback = changeCallback();
  const running = callback([item], 'update');
  const signal = await started.promise;
  active = b;
  await configService.setActiveServerById('b');
  expect(signal.aborted).toBe(true);
  response.resolve({ hash: item.profileHash, type: item.type, version: 99 });
  await running;
  await callback([item], 'update');
  expect(oldAPI.updateRecord).toHaveBeenCalledTimes(1);
  expect(await storage.getItem(item.profileHash)).toMatchObject({
    version: 10,
    syncStatus: HistorySyncStatus.NeedSync,
  });
});

test('rechecks the committed row after a queued edit fails to save', async () => {
  const item = await storage.addItem(pendingItem());
  const saving = deferred<void>();
  const failed = deferred<void>();
  jest.spyOn(database, 'save').mockImplementationOnce(() => {
    saving.resolve();
    return failed.promise;
  });
  const edit = storage.togglePin(item.profileHash);
  await saving.promise;
  const updating = changeCallback()([item], 'update');
  failed.reject(new Error('disk full'));
  await expect(edit).rejects.toThrow('disk full');
  await updating;
  expect(oldAPI.updateRecord).toHaveBeenCalledWith(
    item.type,
    item.profileHash,
    expect.objectContaining({ version: 10, pinned: false }),
    expect.anything()
  );
});

test.each(['webdav', 's3'] as const)(
  'organizing remote-only items after switching to %s sends no update to A',
  async (type) => {
    const item = await storage.addItem({ ...pendingItem(), type: 'Image', hasData: true });
    const oldCallback = changeCallback();
    active = { type, url: 'https://storage.test' };
    await service.ensureInitialized(active);
    const listeners = new Set(
      jest.mocked(historyService.addChangeCallback).mock.calls.map(([fn]) => fn)
    );
    for (const [fn] of jest.mocked(historyService.removeChangeCallback).mock.calls) {
      listeners.delete(fn);
    }
    const notifications = jest.fn();
    storage.setOnChangeCallback((items, action) => {
      notifications(items, action);
      listeners.forEach((fn) => fn(items, action));
    });
    await storage.convertToLocalRecords();
    expect(notifications).toHaveBeenCalledWith(
      [expect.objectContaining({ profileHash: item.profileHash })],
      'delete'
    );
    expect(listeners.has(oldCallback)).toBe(false);
    expect(await storage.getItem(item.profileHash)).toBeNull();
    expect(oldAPI.updateRecord).not.toHaveBeenCalled();
  }
);

test('a late text upload preserves the edit and the next sync uploads the committed version', async () => {
  const item = await storage.addItem({ ...pendingItem(), syncStatus: HistorySyncStatus.LocalOnly });
  const started = deferred<void>();
  const response = deferred<HistoryRecordDto>();
  oldAPI.uploadRecord.mockImplementationOnce(() => {
    started.resolve();
    return response.promise;
  });
  const uploading = changeCallback()([item], 'add');
  await started.promise;
  await storage.togglePin(item.profileHash);
  response.resolve({ hash: item.profileHash, type: item.type, version: 10 });
  await uploading;
  expect(await storage.getItem(item.profileHash)).toMatchObject({
    version: 11,
    pinned: true,
    syncStatus: HistorySyncStatus.NeedSync,
  });
  await service.syncIncremental();
  expect(oldAPI.uploadRecord).toHaveBeenCalledTimes(1);
  expect(oldAPI.updateRecord).toHaveBeenLastCalledWith(
    item.type,
    item.profileHash,
    expect.objectContaining({ version: 11, pinned: true }),
    expect.anything()
  );
  expect(await storage.getItem(item.profileHash)).toMatchObject({
    version: 12,
    pinned: true,
    syncStatus: HistorySyncStatus.Synced,
  });
});

test.each(['success', 'conflict'])(
  'create %s at the same version adopts the server flags without another PATCH',
  async (result) => {
    const item = await storage.addItem({
      ...pendingItem(),
      starred: false,
      syncStatus: HistorySyncStatus.LocalOnly,
    });
    const started = deferred<void>();
    const response = deferred<HistoryRecordDto>();
    oldAPI.uploadRecord.mockImplementationOnce(() => {
      started.resolve();
      return response.promise;
    });
    const uploading = changeCallback()([item], 'add');
    await started.promise;
    await storage.togglePin(item.profileHash);
    const remote = {
      hash: item.profileHash,
      type: item.type,
      version: 11,
      starred: true,
      pinned: false,
    };
    if (result === 'conflict') {
      response.reject(new SyncConflictError('already exists', remote));
    } else {
      response.resolve(remote);
    }
    await uploading;
    expect(await storage.getItem(item.profileHash)).toMatchObject({
      starred: true,
      pinned: false,
      version: 11,
      syncStatus: HistorySyncStatus.Synced,
    });
  }
);

describe.each(['pull', 'push'])('desktop history merge through %s', (entry) => {
  test.each([
    { localVersion: 11, remoteVersion: 10, gap: 0, localWins: true },
    { localVersion: 11, remoteVersion: 11, gap: 300000, localWins: false },
    { localVersion: 10, remoteVersion: 11, gap: -300000, localWins: false },
    { localVersion: 10, remoteVersion: 11, gap: -300001, localWins: true },
    { localVersion: 11, remoteVersion: 10, gap: 300001, localWins: false },
  ])(
    'local $localVersion vs remote $remoteVersion, timestamp gap $gap',
    async ({ localVersion, remoteVersion, gap, localWins }) => {
      const time = Date.now();
      const item = await storage.addItem({
        ...pendingItem(),
        version: localVersion,
        lastModified: time,
        pinned: true,
      });
      const remote = {
        hash: item.profileHash,
        type: item.type,
        version: remoteVersion,
        lastModified: new Date(time + gap).toISOString(),
        pinned: false,
        starred: false,
      };
      if (entry === 'pull') {
        oldAPI.queryRecords.mockResolvedValueOnce([remote]);
        await service.syncIncremental();
        expect(oldAPI.updateRecord).toHaveBeenCalledTimes(localWins ? 1 : 0);
      } else {
        const callback = mockOnRemote.mock.calls.at(-1)![0];
        await callback(remote);
      }
      expect(await storage.getItem(item.profileHash)).toMatchObject({
        pinned: localWins,
        starred: localWins,
      });
    }
  );
});

test.each(['syncclipboard', 'webdav', 's3'] as const)(
  'switching to %s unbinds the transfer queue; refreshing the same account keeps it',
  async (type) => {
    await service.ensureInitialized(a);
    expect(mockSetHistoryAPI.mock.calls).toEqual([[oldAPI]]);
    active = { ...b, type };
    await configService.setActiveServerById('b');
    expect(mockSetHistoryAPI.mock.calls).toEqual([[oldAPI], [null]]);
    await service.ensureInitialized(active);
    const expected = type === 'syncclipboard' ? [[oldAPI], [null], [newAPI]] : [[oldAPI], [null]];
    expect(mockSetHistoryAPI.mock.calls).toEqual(expected);
  }
);
