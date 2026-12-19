import { nativeUploadMultipart } from 'native-util';
import type { HistoryChangedEvent, RemoteHistoryChangedCallback } from 'signalr-client';
import axios, { type InternalAxiosRequestConfig } from 'axios';
import { HistorySyncService } from '@/services/history/HistorySyncService';
import { historyService } from '@/services/history/HistoryService';
import { S3Client } from '@/api/clients/S3Client';
import { SyncClipboardClient } from '@/api/clients/SyncClipboardClient';
import { getAPIClient, subscribeActiveClientChange } from '@/services/ClientFactory';
import { configStorage } from '@/storage/ConfigStorage';
import { configService } from '@/services/ConfigService';
import { HistoryDatabase } from '@/storage/HistoryDatabase';
import { HistoryStorage } from '@/storage/HistoryStorage';
import { createHistoryItem, HistorySyncStatus } from '@/types/clipboard';
import { RecordNotFoundError, SyncConflictError } from '@/errors';
import type { ServerConfig } from '@/types/api';
import type { HistoryRecordDto } from '@/types/history';
import { createHistorySqlite } from '../helpers/historySqlite';

jest.mock('native-util', () => ({ nativeUploadMultipart: jest.fn() }));
jest.mock('expo-modules-core', () => ({ requireNativeModule: jest.fn() }));
jest.mock('expo-application', () => ({ nativeApplicationVersion: '1.0.0' }));
jest.mock('@/utils/index', () => ({ isTextInvalid: jest.fn() }));
jest.mock('@/services/history/HistoryService', () => ({
  historyService: { addChangeCallback: jest.fn(), removeChangeCallback: jest.fn() },
}));
jest.mock('@/services/history/HistoryTransferQueue', () => ({
  getHistoryTransferQueue: () => ({
    start: jest.fn(),
    stop: mockStopQueue,
    setHistoryAPI: mockSetHistoryAPI,
  }),
}));
jest.mock('@/storage/ConfigStorage', () => ({
  configStorage: {
    getConfig: () => mockGetConfig(),
    updateModule: jest.fn(),
    updateConfig: jest.fn(async (updates) => {
      mockEnabled = updates.enableHistorySync ?? mockEnabled;
    }),
    replaceConfig: jest.fn(async (saved) => {
      mockEnabled = saved.enableHistorySync;
    }),
  },
}));
jest.mock('@/utils/fileStorage', () => ({
  deleteHistoryFileDir: jest.fn(),
  initFileStorage: jest.fn(),
  HISTORY_BASE_DIR: { exists: false },
}));
function mockHistoryChannel() {
  const listeners = new Set<RemoteHistoryChangedCallback>();
  return {
    onRemoteHistoryChanged: (listener: RemoteHistoryChangedCallback) => {
      mockOnRemote(listener);
      listeners.add(listener);
    },
    offRemoteHistoryChanged: (listener: RemoteHistoryChangedCallback) => listeners.delete(listener),
    connect: jest.fn().mockResolvedValue(undefined),
    clearCallbacks: () => listeners.clear(),
    disconnect: jest.fn().mockResolvedValue(undefined),
    emit: async (event: HistoryChangedEvent) => {
      await Promise.all([...listeners].map((listener) => listener(event)));
    },
  };
}
let mockLastChannel: ReturnType<typeof mockHistoryChannel>;
jest.mock('signalr-client', () => ({
  createSignalRClient: () => (mockLastChannel = mockHistoryChannel()),
}));

function api() {
  return {
    getServerTime: jest.fn().mockImplementation(async () => new Date()),
    queryRecords: jest.fn().mockResolvedValue([]),
    updateRecord: jest.fn().mockResolvedValue({ version: 12 }),
    uploadRecord: jest.fn().mockResolvedValue({ version: 12 }),
  };
}
const a: ServerConfig = {
  id: 'a',
  type: 'syncclipboard',
  url: 'https://a.test',
  username: 'user',
  password: 'old-password',
};
const b: ServerConfig = { id: 'b', type: 'syncclipboard', url: 'https://b.test' };
const mockSetHistoryAPI = jest.fn();
const mockStopQueue = jest.fn().mockResolvedValue(undefined);
const oldAPI = api();
const newAPI = api();
const mockGetConfig = jest.fn();
const mockOnRemote = jest.fn();
const s3Options = { bucketName: 'history-test', username: 'key', password: 'secret' };
let active: ServerConfig;
let mockEnabled = true;
let database: HistoryDatabase;
let storage: HistoryStorage;
let service: HistorySyncService;
const config = () => ({
  servers: [active, ...[a, b].filter((server) => server.id !== active.id)],
  activeServerIndex: 0,
  enableHistorySync: mockEnabled,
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

let startupNotifications = 0;
let persistedClient: Awaited<ReturnType<typeof getAPIClient>>;

beforeAll(async () => {
  active = a;
  mockGetConfig.mockImplementation(async () => config());
  const unsubscribe = subscribeActiveClientChange(() => {
    startupNotifications++;
  });
  const persisted = deferred<ServerConfig>();
  const read = jest.spyOn(configService, 'getActiveServer').mockReturnValueOnce(persisted.promise);
  try {
    const client = getAPIClient();
    await configService.updateModule('appearance', { theme: 'dark' });
    persisted.resolve(a);
    persistedClient = await client;
  } finally {
    read.mockRestore();
    unsubscribe();
  }
});

test('initializing the persisted client during an appearance write does not publish a switch', () => {
  expect(persistedClient).toBeInstanceOf(SyncClipboardClient);
  expect(startupNotifications).toBe(0);
});

beforeEach(async () => {
  jest.clearAllMocks();
  mockSetHistoryAPI.mockReset();
  jest
    .spyOn(SyncClipboardClient.prototype, 'getServerTime')
    .mockImplementation(newAPI.getServerTime);
  jest
    .spyOn(SyncClipboardClient.prototype, 'getHistoryCapabilities')
    .mockResolvedValue({ historyTitle: false, historyTags: false });
  jest.spyOn(SyncClipboardClient.prototype, 'queryRecords').mockImplementation(newAPI.queryRecords);
  mockEnabled = true;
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
  await configService.setActiveServerById('a');
  Object.assign(await getAPIClient(), oldAPI);
  service = new HistorySyncService();
  await service.ensureInitialized();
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

test('写入失败时保留旧客户端的历史整理，提交切服后才取消', async () => {
  const reorganize = new AbortController();
  service.setReorganizeAbortController(reorganize);
  const original = await getAPIClient();
  jest.mocked(configStorage.updateConfig).mockRejectedValueOnce(new Error('write failed'));
  await expect(configService.setActiveServerById('b')).rejects.toThrow('write failed');
  expect(await getAPIClient()).toBe(original);
  expect(reorganize.signal.aborted).toBe(false);

  active = b;
  await configService.setActiveServerById('b');
  expect(await getAPIClient()).not.toBe(original);
  expect(reorganize.signal.aborted).toBe(true);
});

test.each(['webdav', 's3'] as const)(
  'switching to %s detaches a callback already waiting on its local record',
  async (type) => {
    const item = await storage.addItem(pendingItem());
    const callback = changeCallback();
    const waiting = deferred<typeof item>();
    const readRecord = jest.spyOn(storage, 'getSyncSnapshot').mockReturnValueOnce(waiting.promise);
    const running = callback([item], 'update');
    active = { ...s3Options, id: 'storage', type, url: 'https://storage.test' };
    await configService.setActiveServerById('storage');
    await service.ensureInitialized();
    waiting.resolve(item);
    await running;
    expect(readRecord).toHaveBeenCalledTimes(1);
    expect(service.isInitialized()).toBe(false);
    expect(historyService.removeChangeCallback).toHaveBeenCalledWith(callback);
    expect(oldAPI.updateRecord).not.toHaveBeenCalled();
  }
);

test.each([
  { status: 409, localDeleted: false, reply: { isDelete: true }, expected: true },
  { status: 409, localDeleted: true, reply: { isDelete: false }, expected: false },
  { status: 200, localDeleted: false, reply: { isDelete: true }, expected: true },
  { status: 200, localDeleted: true, reply: { isDelete: false }, expected: false },
  { status: 409, localDeleted: false, reply: { isDeleted: true }, expected: true },
  { status: 200, localDeleted: true, reply: {}, expected: true },
])(
  'PATCH $status 按回执 $reply 更新本地删除状态 $localDeleted',
  async ({ status, localDeleted, reply, expected }) => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.replaceProperty(axios.defaults, 'adapter', async (config: InternalAxiosRequestConfig) => {
      const response = {
        config,
        status,
        statusText: status === 409 ? 'Conflict' : 'OK',
        headers: {},
        data: { ...reply, version: 12, starred: false },
      };
      if (status === 409) {
        throw new axios.AxiosError('Conflict', 'ERR_BAD_REQUEST', config, undefined, response);
      }
      return response;
    });
    const client = new SyncClipboardClient({ baseURL: a.url });
    oldAPI.updateRecord.mockImplementationOnce(client.updateRecord.bind(client));
    const item = await storage.addItem({ ...pendingItem(), isDeleted: localDeleted });

    await changeCallback()([item], 'update');

    expect(await storage.getItem(item.profileHash)).toMatchObject({
      isDeleted: expected,
      version: 12,
      starred: false,
      syncStatus: HistorySyncStatus.Synced,
    });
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
  await configService.setActiveServerById('b');
  Object.assign(await getAPIClient(), newAPI);
  await service.ensureInitialized();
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
    active = { ...s3Options, id: 'storage', type, url: 'https://storage.test' };
    await configService.setActiveServerById('storage');
    await service.ensureInitialized();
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
        title: 'local',
        tags: ['local'],
        lastModified: time,
        pinned: true,
      });
      const remote = {
        hash: item.profileHash,
        type: item.type,
        version: remoteVersion,
        title: ' remote ',
        tags: [' server ', 'server'],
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
        title: localWins ? 'local' : 'remote',
        tags: localWins ? ['local'] : ['server'],
        pinned: localWins,
        starred: localWins,
      });
    }
  );
});

test.each(['syncclipboard', 'webdav', 's3'] as const)(
  'switching to %s unbinds the transfer queue; refreshing the same account keeps it',
  async (type) => {
    await service.ensureInitialized();
    const previous = await getAPIClient();
    expect(mockSetHistoryAPI.mock.calls).toEqual([[previous]]);
    active = { ...b, ...s3Options, type };
    await configService.setActiveServerById('b');
    expect(mockSetHistoryAPI.mock.calls).toEqual([[previous], [null]]);
    if (type === 'syncclipboard') {
      const current = await getAPIClient();
      Object.assign(current, newAPI);
      await service.ensureInitialized();
      expect(mockSetHistoryAPI).toHaveBeenLastCalledWith(current);
      await service.syncAll();
    } else {
      if (type === 's3') {
        expect(await getAPIClient()).toBeInstanceOf(S3Client);
      }
      await expect(service.ensureInitialized()).resolves.toBe(false);
      expect(mockStopQueue).toHaveBeenCalled();
      expect(mockSetHistoryAPI.mock.calls).toEqual([[previous], [null]]);
    }
  }
);

test('disabling history sync immediately revokes the queue without switching clients', async () => {
  const previous = await getAPIClient();
  await configService.updateModule('history', { enableHistorySync: false });
  expect(await getAPIClient()).toBe(previous);
  expect(service.isInitialized()).toBe(false);
  expect(mockSetHistoryAPI).toHaveBeenLastCalledWith(null);
});

test('a sync after re-enabling waits for an old cancelled query and fetches its own records', async () => {
  const started = deferred<void>();
  const oldResponse = deferred<HistoryRecordDto[]>();
  oldAPI.queryRecords.mockImplementationOnce(() => {
    started.resolve();
    return oldResponse.promise;
  });
  const previous = service.syncIncremental();
  await started.promise;
  await configService.updateModule('history', { enableHistorySync: false });
  await configService.updateModule('history', { enableHistorySync: true });
  await service.ensureInitialized();
  const current = service.syncIncremental();
  expect(oldAPI.queryRecords).toHaveBeenCalledTimes(1);
  oldResponse.resolve([]);
  await Promise.all([previous, current]);
  expect(oldAPI.queryRecords).toHaveBeenCalledTimes(2);
});

test('replacing credentials at the same URL binds history queries and transfers to the new active client', async () => {
  const previous = await getAPIClient();
  const oldListener = mockOnRemote.mock.lastCall?.[0];
  expect(mockSetHistoryAPI.mock.lastCall?.[0]).toBe(previous);
  const adapter = jest.fn(async (config: InternalAxiosRequestConfig) => ({
    data: { version: 12 },
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
  }));
  jest.replaceProperty(axios.defaults, 'adapter', adapter);
  active = { ...a, password: 'new-password' };
  await configService.setActiveServerById('a');
  const current = await getAPIClient();

  // 通知立即解绑，任务恢复前历史页和旧连接均不能处理 B 的数据。
  expect(service.isInitialized()).toBe(false);
  expect(mockSetHistoryAPI).toHaveBeenLastCalledWith(null);
  expect(newAPI.queryRecords).not.toHaveBeenCalled();
  // 旧连接还未经过任务刷新，此时旧回调失效，新回调尚未注册。
  expect(mockOnRemote).toHaveBeenCalledTimes(1);
  await oldListener({ type: 'Text', hash: 'obsolete', version: 1 });
  expect(await storage.getItem('obsolete')).toBeNull();
  await service.ensureInitialized();
  expect(mockOnRemote).toHaveBeenCalledTimes(2);
  await service.syncAll();
  const item = await storage.addItem(pendingItem());
  await service.syncPinStatus('Text', item.profileHash, true);

  expect(current).not.toBe(previous);
  expect(mockSetHistoryAPI.mock.lastCall?.[0]).toBe(current);
  expect(newAPI.queryRecords).toHaveBeenCalled();
  expect(oldAPI.queryRecords).not.toHaveBeenCalled();
  expect(adapter).toHaveBeenCalledWith(
    expect.objectContaining({
      baseURL: a.url,
      url: '/api/history/Text/sample',
      headers: expect.objectContaining({ Authorization: `Basic ${btoa('user:new-password')}` }),
    })
  );
});

test('failed SignalR subscription releases the client and queue so initialization can retry', async () => {
  active = b;
  await configService.setActiveServerById('b');
  mockOnRemote.mockImplementationOnce(() => {
    throw new Error('native unavailable');
  });
  await expect(service.ensureInitialized()).rejects.toThrow('native unavailable');
  expect(service.isInitialized()).toBe(false);
  expect(mockSetHistoryAPI).toHaveBeenLastCalledWith(null);
  expect(mockStopQueue).toHaveBeenCalled();
  await expect(service.ensureInitialized()).resolves.toBe(true);
  await service.syncAll();
});

test('only committed history changes reach the module listener and the running service on import', async () => {
  const notify = jest.fn();
  const unsubscribe = configService.subscribeModule('history', notify);
  try {
    await configService.updateModule('appearance', { theme: 'dark' });
    jest.mocked(configStorage.replaceConfig).mockRejectedValueOnce(new Error('disk full'));
    await expect(configService.importConfig(JSON.stringify(config()))).rejects.toThrow('disk full');
    expect(notify).not.toHaveBeenCalled();
    expect(service.isInitialized()).toBe(true);

    await configService.importConfig(JSON.stringify({ ...config(), enableHistorySync: false }));
    expect(service.isInitialized()).toBe(false);
    const reorganizing = new AbortController();
    service.setReorganizeAbortController(reorganizing);
    expect(notify).toHaveBeenCalledTimes(1);
    const [history] = notify.mock.calls[0];
    expect(history.enableHistorySync).toBe(false);
    expect(history).not.toHaveProperty('servers');

    const rebound = deferred<void>();
    mockSetHistoryAPI.mockImplementationOnce(() => rebound.resolve());
    await configService.importConfig(JSON.stringify({ ...config(), enableHistorySync: true }));
    await rebound.promise;
    expect(reorganizing.signal.aborted).toBe(true);
    expect(service.isInitialized()).toBe(true);
  } finally {
    unsubscribe();
  }
});

test('同一 URL 切换账号时，旧连接断开前的历史推送只属于旧客户端', async () => {
  const first = await getAPIClient();
  if (!(first instanceof SyncClipboardClient)) {
    throw new Error('Expected SyncClipboard client A');
  }
  await first.connectSignalR();
  const channelA = mockLastChannel;
  const disconnecting = deferred<void>();
  channelA.disconnect.mockReturnValueOnce(disconnecting.promise);
  try {
    active = { ...a, id: 'b', username: 'second' };
    await configService.setActiveServerById('b');
    await service.ensureInitialized();
    await service.syncAll();
    expect(channelA.disconnect).toHaveBeenCalledTimes(1);
    const second = await getAPIClient();
    if (!(second instanceof SyncClipboardClient)) {
      throw new Error('Expected SyncClipboard client B');
    }
    await second.connectSignalR();
    const channelB = mockLastChannel;
    expect(channelB).not.toBe(channelA);
    expect(channelB.connect).toHaveBeenCalledWith(
      expect.objectContaining({ url: a.url, username: 'second' })
    );
    const event = {
      type: 'Text',
      hash: 'source-test',
      text: 'from A',
      hasData: false,
      size: 0,
      starred: false,
      pinned: false,
      version: 1,
      isDeleted: false,
    };
    await channelA.emit(event);
    expect(await storage.getItem(event.hash)).toBeNull();
    await channelB.emit({ ...event, text: 'from B' });
    expect(await storage.getItem(event.hash)).toMatchObject({ text: 'from B' });
  } finally {
    disconnecting.resolve();
  }
});

test.each([
  { historyTitle: false, historyTags: false, patches: 0 },
  { historyTitle: true, historyTags: false, patches: 1 },
  { historyTitle: false, historyTags: true, patches: 0 },
])(
  '仅向支持缺失字段的服务器补传已知非空数据 $historyTitle/$historyTags',
  async ({ historyTitle, historyTags, patches }) => {
    jest
      .mocked(SyncClipboardClient.prototype.getHistoryCapabilities)
      .mockResolvedValue({ historyTitle, historyTags });
    const local = await storage.addItem({
      ...pendingItem(),
      title: 'local',
      tags: ['old'],
      syncStatus: HistorySyncStatus.Synced,
    });
    oldAPI.queryRecords.mockResolvedValueOnce([
      { hash: local.profileHash, type: 'Text', version: 12, title: null, tags: [] },
    ]);
    await service.syncIncremental();
    expect(oldAPI.updateRecord).toHaveBeenCalledTimes(patches);
    if (patches) {
      expect(oldAPI.updateRecord).toHaveBeenCalledWith(
        'Text',
        local.profileHash,
        expect.objectContaining({ title: 'local', tags: [], version: 12 }),
        expect.anything()
      );
    }
    expect((await database.load())[0]).toMatchObject({
      title: 'local',
      tags: [],
      version: 12,
      syncStatus: HistorySyncStatus.Synced,
    });
  }
);

test('相同版本和时间的推送可以补全并清空字段，未知字段保留，删除后不再补传', async () => {
  jest
    .mocked(SyncClipboardClient.prototype.getHistoryCapabilities)
    .mockResolvedValue({ historyTitle: true, historyTags: true });
  const push = mockOnRemote.mock.calls.at(-1)![0];
  const event = { type: 'Text', hash: 'A', version: 7, lastModified: new Date().toISOString() };
  await push(event);
  await push({ ...event, title: ' Hello ', tags: ['é', 'e\u0301'] });
  expect((await database.load())[0]).toMatchObject({ title: 'Hello', tags: ['é'] });
  await push({ ...event, title: '', tags: null });
  expect((await database.load())[0]).toMatchObject({
    title: '',
    tags: ['é'],
    syncStatus: HistorySyncStatus.NeedSync,
  });
  await push({ ...event, version: 8, isDeleted: true });
  expect((await database.load())[0]).toMatchObject({
    isDeleted: true,
    tags: ['é'],
    syncStatus: HistorySyncStatus.Synced,
  });
});

test.each([200, 409])('PATCH %i 忽略未知字段，应用规范化及清空值', async (status) => {
  const local = await storage.addItem({ ...pendingItem(), title: 'local', tags: ['old'] });
  const reply = { type: local.type, hash: local.profileHash, title: null, tags: [], version: 12 };
  if (status === 409) {
    oldAPI.updateRecord.mockRejectedValueOnce(new SyncConflictError('conflict', reply));
  } else {
    oldAPI.updateRecord.mockResolvedValueOnce(reply);
  }
  await changeCallback()([local], 'update');
  expect((await database.load())[0]).toMatchObject({
    title: 'local',
    tags: [],
    version: 12,
    syncStatus: HistorySyncStatus.Synced,
  });
});

test('发送时省略未知字段，迟到的冲突回执不覆盖请求期间的标题和标签编辑', async () => {
  const item = await storage.addItem(pendingItem());
  oldAPI.updateRecord.mockImplementationOnce(async (_type, _hash, update) => {
    expect(JSON.parse(JSON.stringify(update))).not.toHaveProperty('title');
    expect(JSON.parse(JSON.stringify(update))).not.toHaveProperty('tags');
    await storage.updateMetadata(item.profileHash, { title: 'new', tags: ['工作'] });
    throw new SyncConflictError('late', {
      hash: item.profileHash,
      type: item.type,
      title: 'remote',
      tags: [],
      version: 12,
    });
  });
  await changeCallback()([item], 'update');
  expect((await database.load())[0]).toMatchObject({
    title: 'new',
    tags: ['工作'],
    version: 11,
    syncStatus: HistorySyncStatus.NeedSync,
  });
});

test('multipart 以字符串标题及 JSON 标签上传，区分未知和清空', async () => {
  const client = new SyncClipboardClient({ baseURL: a.url });
  const record = { hash: 'ABC', type: 'Text' } as const;
  jest.spyOn(client, 'getRecord').mockResolvedValue(record);
  await client.uploadRecord(record);
  await client.uploadRecord({ ...record, title: '', tags: [] });
  await client.uploadRecord({ ...record, title: '标题', tags: ['a,b', '中文'] });
  expect(jest.mocked(nativeUploadMultipart).mock.calls.map((call) => call[2])).toEqual([
    record,
    { ...record, title: '', tags: '[]' },
    { ...record, title: '标题', tags: '["a,b","中文"]' },
  ]);
});

test('旧服务器能力接口 404 时继续同步，重连后重新识别标签和标题能力', async () => {
  jest.mocked(SyncClipboardClient.prototype.getHistoryCapabilities).mockRestore();
  const adapter = jest.fn(async (config: InternalAxiosRequestConfig) => ({
    config,
    status: 200,
    statusText: 'OK',
    headers: {},
    data: { historySync: true, historyTags: true },
  }));
  adapter.mockImplementationOnce(async (config) => ({
    config,
    status: 404,
    statusText: 'Not Found',
    headers: {},
    data: { historySync: false, historyTags: false },
  }));
  jest.replaceProperty(axios.defaults, 'adapter', adapter);
  const client = new SyncClipboardClient({ baseURL: a.url });
  const legacy = { historyTitle: false, historyTags: false };
  await expect(
    Promise.all([client.getHistoryCapabilities(), client.getHistoryCapabilities()])
  ).resolves.toEqual([legacy, legacy]);
  expect(adapter).toHaveBeenCalledTimes(1);
  expect(adapter.mock.calls[0][0].url).toBe('/api/capabilities');
  await client.disconnectSignalR();
  await expect(client.getHistoryCapabilities()).resolves.toEqual({
    historyTitle: false,
    historyTags: true,
  });
});

test('拉取补传只发送一次，单条非法元数据不影响同批有效记录', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest
    .mocked(SyncClipboardClient.prototype.getHistoryCapabilities)
    .mockResolvedValue({ historyTitle: true, historyTags: true });
  const local = await storage.addItem({
    ...pendingItem(),
    tags: ['local'],
    syncStatus: HistorySyncStatus.Synced,
  });
  storage.setOnChangeCallback(changeCallback());
  oldAPI.queryRecords.mockResolvedValueOnce([
    { hash: 'bad', type: 'Text', title: 'bad\nname' },
    { hash: local.profileHash, type: 'Text', version: 11, title: 'new' },
  ]);
  const pending = deferred<HistoryRecordDto>();
  oldAPI.updateRecord.mockReturnValue(pending.promise);
  try {
    const syncing = service.syncIncremental();
    await new Promise<void>((resolve) => setImmediate(resolve));
    pending.resolve({ hash: local.profileHash, type: 'Text', version: 11, tags: ['local'] });
    await syncing;
    expect(oldAPI.updateRecord).toHaveBeenCalledTimes(1);
    expect(await storage.getItem('bad')).toBeNull();
    expect(await storage.getItem(local.profileHash)).toMatchObject({
      title: 'new',
      tags: ['local'],
      syncStatus: HistorySyncStatus.Synced,
    });
  } finally {
    oldAPI.updateRecord.mockResolvedValue({ version: 12 });
    storage.setOnChangeCallback(null);
  }
});

test('本地收藏较新时不把迟到的旧标签写回服务器，由 PATCH 回执补齐未知值', async () => {
  const local = await storage.addItem(pendingItem());
  oldAPI.queryRecords.mockResolvedValueOnce([
    { type: 'Text', hash: local.profileHash, version: 9, title: 'stale', tags: ['stale'] },
  ]);
  oldAPI.updateRecord.mockResolvedValueOnce({ version: 10, title: 'current', tags: ['current'] });
  await service.syncIncremental();
  const patch = JSON.parse(JSON.stringify(oldAPI.updateRecord.mock.calls[0][2]));
  expect(patch).not.toHaveProperty('tags');
  expect(patch).not.toHaveProperty('title');
  expect(await storage.getItem(local.profileHash)).toMatchObject({
    title: 'current',
    tags: ['current'],
  });
});

test('仅在冲突回执版本推进且字段可补传时重试', async () => {
  jest
    .mocked(SyncClipboardClient.prototype.getHistoryCapabilities)
    .mockResolvedValue({ historyTitle: true, historyTags: false });
  const local = await storage.addItem({ ...pendingItem(), title: 'keep' });
  const reply = new SyncConflictError('conflict', {
    type: 'Text',
    hash: local.profileHash,
    version: 11,
  });
  oldAPI.updateRecord.mockRejectedValueOnce(reply).mockRejectedValueOnce(reply);
  await service.syncIncremental();
  expect(await storage.getItem(local.profileHash)).toMatchObject({
    title: 'keep',
    version: 11,
    syncStatus: HistorySyncStatus.NeedSync,
  });
  await service.syncIncremental();
  expect(await storage.getItem(local.profileHash)).toMatchObject({
    title: 'keep',
    version: 11,
    syncStatus: HistorySyncStatus.Synced,
  });
});

test('非法回执只保留对应记录待同步，不影响其他记录和游标', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  await storage.addItem(pendingItem());
  await storage.addItem({
    ...pendingItem(),
    profileHash: 'creating',
    syncStatus: HistorySyncStatus.LocalOnly,
  });
  oldAPI.updateRecord.mockRejectedValueOnce(
    new SyncConflictError('conflict', { type: 'Text', hash: 'sample', tags: [' '] })
  );
  oldAPI.uploadRecord.mockResolvedValueOnce({
    type: 'Text',
    hash: 'creating',
    title: 'x'.repeat(257),
  });
  await service.syncIncremental();
  expect(await storage.getLastSyncTime()).not.toBeNull();
  expect((await storage.getItem('sample'))?.syncStatus).toBe(HistorySyncStatus.NeedSync);
  expect((await storage.getItem('creating'))?.syncStatus).toBe(HistorySyncStatus.LocalOnly);
  await service.syncIncremental();
  expect((await storage.getItem('sample'))?.syncStatus).toBe(HistorySyncStatus.Synced);
  expect((await storage.getItem('creating'))?.syncStatus).toBe(HistorySyncStatus.Synced);
});

test('服务器拒绝历史同步时，自动创建和 PATCH 均不写入', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest
    .mocked(SyncClipboardClient.prototype.getHistoryCapabilities)
    .mockRejectedValue(new Error('unsupported'));
  const edit = await storage.addItem(pendingItem());
  const create = await storage.addItem({
    ...pendingItem(),
    profileHash: 'creating',
    syncStatus: HistorySyncStatus.LocalOnly,
  });
  await changeCallback()([edit, create], 'add');
  expect(oldAPI.updateRecord).not.toHaveBeenCalled();
  expect(oldAPI.uploadRecord).not.toHaveBeenCalled();
});

test.each([11, 15])(
  '上传期间另改标题，服务器版本 %i 不低于当前版本时采用服务器记录',
  async (version) => {
    const item = await storage.addItem({
      ...pendingItem(),
      title: 'old',
      syncStatus: HistorySyncStatus.LocalOnly,
    });
    oldAPI.uploadRecord.mockImplementationOnce(async () => {
      await storage.updateMetadata(item.profileHash, { title: 'new' });
      return { type: 'Text', hash: item.profileHash, version, title: 'old', tags: ['server'] };
    });
    await changeCallback()([item], 'add');
    expect(await storage.getItem(item.profileHash)).toMatchObject({
      title: 'old',
      tags: ['server'],
      version,
      syncStatus: HistorySyncStatus.Synced,
    });
  }
);

test.each([10, 15])(
  '附件上传期间修改收藏和置顶，按当前版本与服务器版本 %i 比较',
  async (version) => {
    const item = await storage.addItem({
      ...pendingItem(),
      type: 'File',
      hasData: true,
      pinned: false,
      syncStatus: HistorySyncStatus.LocalOnly,
    });
    const signal = new AbortController().signal;
    const sent = await storage.getSyncSnapshot(item.profileHash, signal);
    if (!sent) {
      throw new Error('Missing upload snapshot');
    }
    await storage.toggleStar(item.profileHash);
    await storage.togglePin(item.profileHash);
    await storage.mergeRemoteHistory(
      [
        {
          ...sent,
          version,
          title: 'server',
          lastModified: Date.now(),
          syncStatus: HistorySyncStatus.Synced,
        },
      ],
      signal,
      { sent }
    );
    const expected =
      version === 10
        ? { starred: false, pinned: true, version: 12, syncStatus: HistorySyncStatus.NeedSync }
        : {
            title: 'server',
            starred: true,
            pinned: false,
            version: 15,
            syncStatus: HistorySyncStatus.Synced,
          };
    expect(await storage.getItem(item.profileHash)).toMatchObject(expected);
  }
);
