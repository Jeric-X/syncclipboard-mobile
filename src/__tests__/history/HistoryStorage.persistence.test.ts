import { Directory, File } from 'expo-file-system';
import { getHistoryFileDir } from '@/utils/fileStorage';
import { configService } from '../../services/ConfigService';
import { configStorage } from '../../storage/ConfigStorage';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { HistoryDatabase, type HistorySqlConnection } from '../../storage/HistoryDatabase';
import { createHistorySqlite } from '../helpers/historySqlite';
import { HistoryStorage } from '../../storage/HistoryStorage';
import { createHistoryItem, HistorySyncStatus } from '../../types/clipboard';
import { STORAGE_KEYS } from '../../types/storage';
import { loadLegacyHistory, readLegacyHistoryChunks } from '../../storage/legacyHistory';

const defaultFile = jest.mocked(File).getMockImplementation()!;
let connection: HistorySqlConnection;
let mockMaxHistoryItems = 0;
const mockValues = new Map<string, string>();
jest.mock('expo-modules-core', () => ({ requireNativeModule: jest.fn() }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async (key: string) => {
    const value = mockValues.get(key) ?? null;
    if (value && value.length > 2 * 1024 * 1024) {
      throw new Error('Row too big to fit into CursorWindow requiredPos=0, totalRows=1');
    }
    return value;
  }),
  setItem: jest.fn(async (key: string, value: string) => {
    mockValues.set(key, value);
  }),
  removeItem: jest.fn(async (key: string) => {
    mockValues.delete(key);
  }),
}));
jest.mock('../../utils/fileStorage', () => ({
  getHistoryFileDir: jest.fn(),
  initFileStorage: jest.fn().mockResolvedValue(undefined),
  HISTORY_BASE_DIR: { exists: false },
}));
jest.mock('../../storage/ConfigStorage', () => ({
  configStorage: {
    getConfig: async () => ({
      servers: [],
      activeServerIndex: -1,
      maxHistoryItems: mockMaxHistoryItems,
    }),
    updateConfig: jest.fn(),
  },
}));

function restart() {
  (HistoryStorage as unknown as { instance: null }).instance = null;
  const storage = new HistoryStorage(new HistoryDatabase(async () => connection));
  jest.spyOn(storage, 'cleanupOrphanedData').mockResolvedValue(0);
  jest.spyOn(storage, 'cleanupByCount').mockResolvedValue(0);
  return storage;
}

function item(hash: string, text = hash) {
  return createHistoryItem({
    type: 'Text',
    profileHash: hash,
    text,
    hasData: false,
    timestamp: 100,
    syncStatus: HistorySyncStatus.Synced,
  });
}

beforeEach(async () => {
  connection = (await createHistorySqlite()).connection;
  mockValues.clear();
  mockMaxHistoryItems = 0;
  jest.clearAllMocks();
  jest.useFakeTimers();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  jest.mocked(File).mockImplementation(defaultFile);
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test('large history including a single large text survives repeated process restarts', async () => {
  const records = Array.from({ length: 2000 }, (_, i) => item(`hash-${i}`, '文'.repeat(1000)));
  records.push(item('large-text', 'x'.repeat(3 * 1024 * 1024)));
  await restart().addItems(records);
  for (let i = 0; i < 2; i++) {
    const storage = restart();
    expect(await storage.getCount()).toBe(records.length);
    expect((await storage.getItem('large-text'))?.text).toBe(records.at(-1)?.text);
    await storage.toggleStar('hash-0');
  }
});

test('readable legacy history migrates with local fields and remains readable after restart', async () => {
  mockValues.set(
    STORAGE_KEYS.HISTORY,
    JSON.stringify([{ ...item('old'), starred: true, pinned: true }])
  );
  mockValues.set(STORAGE_KEYS.HISTORY_VERSION, '1');
  const storage = restart();
  expect(await storage.getItem('old')).toMatchObject({ starred: true, pinned: true });
  await storage.addItem(item('new'));
  expect(await restart().getCount()).toBe(2);
});

test('unrelated read failures reject initialization and cannot overwrite persisted history', async () => {
  const original = JSON.stringify([item('old')]);
  mockValues.set(STORAGE_KEYS.HISTORY, original);
  jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error('storage unavailable'));
  const storage = restart();
  await expect(storage.addItem(item('new'))).rejects.toThrow('storage unavailable');
  expect(mockValues.get(STORAGE_KEYS.HISTORY)).toBe(original);
  expect(await storage.getCount()).toBe(1);
});

test('clear persists an empty history so a restart does not restore legacy records', async () => {
  mockValues.set(STORAGE_KEYS.HISTORY, JSON.stringify([item('old')]));
  const storage = restart();
  await storage.initialize();
  await storage.clear();
  expect(await restart().getCount()).toBe(0);
});

test('oversized legacy history migrates all types, local metadata and deleted records without AsyncStorage.getItem', async () => {
  await connection.execAsync(
    'CREATE TABLE catalystLocalStorage (key TEXT PRIMARY KEY, value TEXT)'
  );
  const original = [
    { ...item('text', '中😀'.repeat(800000)), starred: true, pinned: true },
    { ...item('image'), type: 'Image', hasData: true, fileUri: 'file://history/image.png' },
    { ...item('file'), type: 'File', isDeleted: true, version: 42 },
    { ...item('group'), type: 'Group', syncStatus: HistorySyncStatus.NeedSync },
  ];
  await connection.runAsync(
    'INSERT INTO catalystLocalStorage VALUES (?, ?)',
    STORAGE_KEYS.HISTORY,
    JSON.stringify(original)
  );
  await connection.runAsync(
    'INSERT INTO catalystLocalStorage VALUES (?, ?)',
    STORAGE_KEYS.HISTORY_VERSION,
    '1'
  );
  const database = new HistoryDatabase(
    async () => connection,
    () => loadLegacyHistory(() => readLegacyHistoryChunks(connection))
  );
  const storage = new HistoryStorage(database);
  jest.spyOn(storage, 'cleanupOrphanedData').mockResolvedValue(0);
  expect(await storage.getAllItemsIncludingDeleted()).toEqual(
    expect.arrayContaining(original.map((value) => expect.objectContaining(value)))
  );
  expect(AsyncStorage.getItem).not.toHaveBeenCalled();
  expect(await restart().getAllItemsIncludingDeleted()).toHaveLength(4);
  expect(await storage.getLastSyncTime()).toBeNull();
});

test('concurrent initialization and a new clipboard item share one migration', async () => {
  let resolve!: (value: { json: string; version: number }) => void;
  const pending = new Promise<{ json: string; version: number }>((done) => {
    resolve = done;
  });
  const read = jest.fn(() => pending);
  const storage = new HistoryStorage(
    new HistoryDatabase(
      async () => connection,
      () => loadLegacyHistory(read)
    )
  );
  const cleanup = jest.spyOn(storage, 'cleanupOrphanedData').mockResolvedValue(0);
  jest.spyOn(storage, 'cleanupByCount').mockResolvedValue(0);
  const operations = [storage.initialize(), storage.initialize(), storage.addItem(item('new'))];
  resolve({ json: JSON.stringify([item('old')]), version: 0 });
  await Promise.all(operations);
  expect(read).toHaveBeenCalledTimes(1);
  expect(cleanup).toHaveBeenCalledTimes(1);
  expect(await restart().getCount()).toBe(2);
});

test.each(['{invalid', '{}', '[{}]'])(
  'invalid legacy data %s is preserved and never cleaned or overwritten',
  async (json) => {
    mockValues.set(STORAGE_KEYS.HISTORY, json);
    const storage = restart();
    await expect(storage.clear()).rejects.toThrow();
    await expect(storage.addItem(item('new'))).rejects.toThrow();
    expect(storage.cleanupOrphanedData).not.toHaveBeenCalled();
    expect(mockValues.get(STORAGE_KEYS.HISTORY)).toBe(json);
  }
);

test('version zero migration preserves timestamp as lastAccessed and is not repeated', async () => {
  const legacy = { ...item('old'), lastAccessed: undefined, syncStatus: undefined };
  mockValues.set(STORAGE_KEYS.HISTORY, JSON.stringify([legacy]));
  expect(await restart().getItem('old')).toMatchObject({
    lastAccessed: 100,
    syncStatus: HistorySyncStatus.LocalOnly,
  });
  mockValues.set(STORAGE_KEYS.HISTORY, 'corrupted after migration');
  expect(await restart().getCount()).toBe(1);
});

test.each(['-1', '0.5', '2', 'invalid'])(
  'unsupported legacy version %s blocks migration and permits retry after repair',
  async (version) => {
    const original = JSON.stringify([item('old')]);
    mockValues.set(STORAGE_KEYS.HISTORY, original);
    mockValues.set(STORAGE_KEYS.HISTORY_VERSION, version);
    const storage = restart();
    await expect(storage.addItem(item('new'))).rejects.toThrow(
      'Unsupported legacy history version'
    );
    expect(storage.cleanupOrphanedData).not.toHaveBeenCalled();
    expect(await connection.getAllAsync('SELECT * FROM history_meta')).toEqual([]);
    expect(await connection.getAllAsync('SELECT * FROM history_records')).toEqual([]);
    expect(mockValues.get(STORAGE_KEYS.HISTORY)).toBe(original);
    mockValues.set(STORAGE_KEYS.HISTORY_VERSION, '1');
    expect(await storage.getCount()).toBe(1);
    expect(await restart().getItem('old')).toMatchObject({ profileHash: 'old', timestamp: 100 });
  }
);

test('image local hash survives add/update merging and restart', async () => {
  const storage = restart();
  const image = { ...item('image'), type: 'Image' as const, hasData: true };
  await storage.addItem(image);
  await storage.addItem({ ...image, localClipboardHash: 'image-bytes' });
  expect((await restart().getItemByLocalHash('image-bytes'))?.profileHash).toBe('image');
  await storage.addItem(image);
  await storage.addItems([image]);
  expect((await restart().getItem('image'))?.localClipboardHash).toBe('image-bytes');
  await storage.addItems([{ ...image, localClipboardHash: 'updated-bytes' }]);
  expect((await restart().getItem('image'))?.localClipboardHash).toBe('updated-bytes');
});

test.each([
  {
    name: '批量更新同步状态',
    organize: (storage: HistoryStorage) =>
      storage.updateItems([
        { profileHash: 'shared', updates: { syncStatus: HistorySyncStatus.LocalOnly } },
      ]),
  },
  {
    name: '整理为本地记录',
    organize: (storage: HistoryStorage) => storage.convertToLocalRecords(),
  },
])('$name 写盘期间的读取和收藏等待提交，收藏在重启后保留', async ({ organize }) => {
  const database = new HistoryDatabase(async () => connection);
  const storage = new HistoryStorage(database);
  await storage.addItem(item('shared'));
  let writing!: () => void;
  const started = new Promise<void>((resolve) => {
    writing = resolve;
  });
  let resume!: () => void;
  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const save = database.save.bind(database);
  const writes = jest.spyOn(database, 'save').mockImplementationOnce(async (...args) => {
    writing();
    await paused;
    await save(...args);
  });

  const organizing = organize(storage);
  await started;
  const read = jest.fn();
  const reading = storage.getStats().then(read);
  const editing = storage.toggleStar('shared');
  try {
    await jest.advanceTimersByTimeAsync(0);
    expect(read).not.toHaveBeenCalled();
    expect(writes).toHaveBeenCalledTimes(1);
  } finally {
    resume();
    await Promise.all([organizing, reading, editing]);
  }
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ starred: 0 }));
  expect(await restart().getItem('shared')).toMatchObject({
    starred: true,
    syncStatus: HistorySyncStatus.LocalOnly,
  });
});

test('调高保留上限尚在保存时，整理等待提交并按新上限保留本地记录', async () => {
  mockMaxHistoryItems = 10;
  const storage = restart();
  await storage.addItems(Array.from({ length: 12 }, (_, i) => item(String(i))));
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  jest.mocked(configStorage.updateConfig).mockImplementationOnce(async () => {
    await pending;
    mockMaxHistoryItems = 12;
  });
  const saving = configService.updateModule('history', { maxHistoryItems: 12 });
  const organizing = storage.convertToLocalRecords();
  await jest.advanceTimersByTimeAsync(0);
  finish();
  await Promise.all([saving, organizing]);
  expect(await restart().getCount()).toBe(12);
});

test('按数量清理时分别保护带标签和带标题的记录，设置变更后按最新规则清理', async () => {
  const storage = new HistoryStorage(new HistoryDatabase(async () => connection));
  const local = (hash: string, timestamp: number) => ({
    ...item(hash),
    timestamp,
    syncStatus: HistorySyncStatus.LocalOnly,
  });
  await storage.addItems([
    { ...local('both', 1), title: '标题', tags: ['工作'] },
    { ...local('tagged', 2), tags: ['工作'] },
    { ...local('titled', 3), title: '标题' },
    local('older', 4),
    local('newer', 5),
  ]);
  await expect(storage.cleanupByCount(1)).resolves.toBe(1);
  await expect(storage.getItem('older')).resolves.toBeNull();
  const config = await configService.getConfig();
  const read = jest.spyOn(configService, 'getConfig');
  read.mockResolvedValue({ ...config, protectTaggedRecords: false, protectTitledRecords: true });
  await expect(storage.cleanupByCount(1)).resolves.toBe(1);
  await expect(storage.getItem('tagged')).resolves.toBeNull();
  read.mockResolvedValue({ ...config, protectTaggedRecords: true, protectTitledRecords: false });
  await expect(storage.cleanupByCount(1)).resolves.toBe(1);
  await expect(storage.getItem('titled')).resolves.toBeNull();
  await expect(storage.getItem('both')).resolves.toMatchObject({ title: '标题', tags: ['工作'] });
  read.mockResolvedValue({ ...config, protectTaggedRecords: false, protectTitledRecords: false });
  await expect(storage.cleanupByCount(1)).resolves.toBe(1);
  await expect(restart().getAllItemsIncludingDeleted()).resolves.toMatchObject([
    { profileHash: 'newer' },
  ]);
});

test('整理跳过已同步的软删除记录，保留收藏并清理未下载和超限记录', async () => {
  const storage = restart();
  const records = Array.from({ length: 12 }, (_, i) => ({ ...item(String(i)), timestamp: i + 1 }));
  await storage.addItems([
    ...records,
    { ...item('starred'), starred: true },
    { ...item('deleted'), isDeleted: true },
    { ...item('remote'), type: 'File', hasData: true },
  ]);
  mockMaxHistoryItems = 10;
  await storage.convertToLocalRecords();
  const saved = restart();
  expect(await saved.getCount()).toBe(11);
  expect(await saved.getItem('0')).toBeNull();
  expect(await saved.getItem('1')).toBeNull();
  expect(await saved.getItem('remote')).toBeNull();
  expect(await saved.getItem('starred')).toMatchObject({
    starred: true,
    syncStatus: HistorySyncStatus.LocalOnly,
  });
  expect(await saved.getItem('deleted')).toMatchObject({
    isDeleted: true,
    syncStatus: HistorySyncStatus.Synced,
  });
});

test('整理写盘失败时，等待中的收藏从上一次提交恢复并保存', async () => {
  const database = new HistoryDatabase(async () => connection);
  const storage = new HistoryStorage(database);
  await storage.addItem(item('edit'));
  jest.spyOn(database, 'save').mockRejectedValueOnce(new Error('disk full'));
  const organizing = storage.convertToLocalRecords();
  const editing = storage.toggleStar('edit');
  await expect(organizing).rejects.toThrow('disk full');
  await expect(editing).resolves.toBe(true);
  expect(await restart().getItem('edit')).toMatchObject({
    starred: true,
    syncStatus: HistorySyncStatus.NeedSync,
  });
});

test('整理在更新落盘时被取消，保留尚未按数量清理的记录', async () => {
  const database = new HistoryDatabase(async () => connection);
  const storage = new HistoryStorage(database);
  await storage.addItems(Array.from({ length: 12 }, (_, i) => item(String(i))));
  storage.setMaxHistorySize(10);
  const controller = new AbortController();
  const save = database.save.bind(database);
  jest.spyOn(database, 'save').mockImplementationOnce(async (...args) => {
    await save(...args);
    controller.abort();
  });
  await expect(storage.convertToLocalRecords(controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(await restart().getCount()).toBe(12);
});

test.each(['数量', '过期'])('%s清理即使无需删除也能在扫描中接受取消', async (kind) => {
  jest.useRealTimers();
  const database = new HistoryDatabase(async () => connection);
  const storage = new HistoryStorage(database);
  await storage.addItems(Array.from({ length: 512 }, (_, i) => item(String(i))));
  const save = jest.spyOn(database, 'save');
  const controller = new AbortController();
  const cleaning =
    kind === '数量'
      ? storage.cleanupByCount(10, controller.signal)
      : storage.cleanupExpiredSoftDeletes(controller.signal);
  setTimeout(() => controller.abort(), 0);
  await expect(cleaning).rejects.toMatchObject({ name: 'AbortError' });
  expect(save).not.toHaveBeenCalled();
  expect(await storage.getCount()).toBe(512);
});

test('超限清理取消后可重试，跨批次同时间按原顺序淘汰，保留收藏和置顶', async () => {
  jest.useRealTimers();
  const database = new HistoryDatabase(async () => connection);
  const storage = new HistoryStorage(database);
  storage.setSortConfig({ field: 'lastAccessed', order: 'asc' });
  const rows = Array.from({ length: 513 }, (_, i) => ({
    ...item(String(i)),
    syncStatus: HistorySyncStatus.LocalOnly,
    timestamp: ((i * 7) % 13) + 1,
    lastAccessed: i + 1,
    starred: i === 0,
    pinned: i === 1,
  }));
  await storage.addItems(rows);
  const save = jest.spyOn(database, 'save');
  const deleteFile = jest.spyOn(HistoryStorage, 'deleteHistoryFile').mockResolvedValue(true);
  const controller = new AbortController();
  const limit = 97;
  const cleaning = storage.cleanupByCount(limit, controller.signal);
  setTimeout(() => controller.abort(), 0);
  await expect(cleaning).rejects.toMatchObject({ name: 'AbortError' });
  expect(save).not.toHaveBeenCalled();
  expect(deleteFile).not.toHaveBeenCalled();
  expect(await storage.getCount()).toBe(rows.length);

  const expected = rows
    .slice(2)
    .sort((a, b) => a.timestamp - b.timestamp)
    .slice(-limit);
  const retry = storage.cleanupByCount(limit, new AbortController().signal);
  await expect(retry).resolves.toBe(rows.length - limit - 2);
  const saved = await restart().getAllItems();
  expect(new Set(saved.map((row) => row.profileHash))).toEqual(
    new Set(['0', '1', ...expected.map((row) => row.profileHash)])
  );
  expect(save).toHaveBeenCalledTimes(1);
});

test('过期清理取消后保留原记录，重试只删除过期记录', async () => {
  jest.useRealTimers();
  const database = new HistoryDatabase(async () => connection);
  const storage = new HistoryStorage(database);
  const expired = Array.from({ length: 257 }, (_, i) => ({
    ...item('OLD-' + i),
    isDeleted: true,
    lastModified: 100,
  }));
  await storage.addItems([...expired, { ...item('recent'), isDeleted: true }]);
  const save = jest.spyOn(database, 'save');
  const deleteFile = jest.spyOn(HistoryStorage, 'deleteHistoryFile').mockResolvedValue(true);
  const controller = new AbortController();
  const cleaning = storage.cleanupExpiredSoftDeletes(controller.signal);
  setTimeout(() => controller.abort(), 0);
  await expect(cleaning).rejects.toMatchObject({ name: 'AbortError' });
  expect(save).not.toHaveBeenCalled();
  expect(deleteFile).not.toHaveBeenCalled();
  expect(await storage.getSoftDeletedItems()).toHaveLength(expired.length + 1);

  const retry = storage.cleanupExpiredSoftDeletes(new AbortController().signal);
  await expect(retry).resolves.toBe(expired.length);
  expect(save).toHaveBeenCalledTimes(1);
  expect(await restart().getSoftDeletedItems()).toMatchObject([{ profileHash: 'recent' }]);
});

test('多条过期软删除在同一次写盘中清理', async () => {
  const database = new HistoryDatabase(async () => connection);
  const storage = new HistoryStorage(database);
  await storage.addItems([
    { ...item('a'), isDeleted: true, lastModified: 100 },
    { ...item('b'), isDeleted: true, lastModified: 200 },
    { ...item('recent'), isDeleted: true, lastModified: Date.now() },
  ]);
  const saves = jest.spyOn(database, 'save');
  expect(await storage.cleanupExpiredSoftDeletes()).toBe(2);
  expect(saves).toHaveBeenCalledTimes(1);
  expect(await restart().getAllItemsIncludingDeleted()).toMatchObject([{ profileHash: 'recent' }]);
});

test('数量清理取得存储锁后使用最新上限，显式指定的上限仍然生效', async () => {
  const storage = new HistoryStorage(new HistoryDatabase(async () => connection));
  await storage.addItems(
    Array.from({ length: 12 }, (_, i) => ({
      ...item(String(i)),
      syncStatus: HistorySyncStatus.LocalOnly,
    }))
  );
  storage.setMaxHistorySize(10);
  const editing = storage.toggleStar('0');
  const cleanup = storage.cleanupByCount();
  storage.setMaxHistorySize(12);
  await editing;
  await expect(cleanup).resolves.toBe(0);
  await expect(storage.cleanupByCount(10)).resolves.toBe(1);
});

test('取消等待同一把锁的读取和写入时立即退出', async () => {
  const db = new HistoryDatabase(async () => connection);
  const storage = new HistoryStorage(db);
  await storage.addItem(item('held'));
  let started!: () => void;
  let resume!: () => void;
  const writing = new Promise<void>((resolve) => {
    started = resolve;
  });
  const pause = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const save = db.save.bind(db);
  jest.spyOn(db, 'save').mockImplementationOnce(async (...args) => {
    started();
    await pause;
    await save(...args);
  });
  const holding = storage.toggleStar('held');
  await writing;
  const controller = new AbortController();
  const read = storage.getItem('held', controller.signal);
  const edit = storage.togglePin('held', controller.signal);
  const outcomes = Promise.allSettled([read, edit]);
  const settled = jest.fn();
  void outcomes.then(settled);
  try {
    controller.abort();
    await jest.advanceTimersByTimeAsync(0);
    expect(settled).toHaveBeenCalledWith([
      expect.objectContaining({
        status: 'rejected',
        reason: expect.objectContaining({ name: 'AbortError' }),
      }),
      expect.objectContaining({
        status: 'rejected',
        reason: expect.objectContaining({ name: 'AbortError' }),
      }),
    ]);
  } finally {
    resume();
    await Promise.all([holding, outcomes]);
  }
  expect(await storage.getItem('held')).toMatchObject({ starred: true, pinned: false });
});

test('较大批次接受事件循环中的取消，后续写入不会提交半次添加', async () => {
  jest.useRealTimers();
  const storage = restart();
  await storage.addItem(item('original'));
  const controller = new AbortController();
  const rows = Array.from({ length: 512 }, (_, i) => item(String(i)));
  const adding = storage.addItems(rows, controller.signal);
  setTimeout(() => controller.abort(), 0);
  await expect(adding).rejects.toMatchObject({ name: 'AbortError' });
  await storage.togglePin('original');
  expect(await restart().getAllItems()).toMatchObject([{ profileHash: 'original', pinned: true }]);
});

test('批量软删除接受外部取消，只保存并通知已处理的记录', async () => {
  jest.useRealTimers();
  const storage = restart();
  const hashes = Array.from({ length: 300 }, (_, i) => String(i));
  await storage.addItems(hashes.map((hash) => item(hash)));
  const notify = jest.fn();
  storage.setOnChangeCallback(notify);
  const controller = new AbortController();
  const remove = jest.spyOn(HistoryStorage, 'deleteHistoryFile').mockResolvedValue(true);
  const deleting = storage.softDeleteItems(hashes, controller.signal);
  setTimeout(() => controller.abort(), 0);
  await expect(deleting).rejects.toMatchObject({ name: 'AbortError' });
  const processed = remove.mock.calls.map(([, hash]) => hash);
  expect(processed.length).toBeGreaterThan(0);
  expect(processed.length).toBeLessThan(hashes.length);
  expect(notify).toHaveBeenCalledWith(
    processed.map((profileHash) => expect.objectContaining({ profileHash, isDeleted: true })),
    'update'
  );
  expect(await restart().getCount()).toBe(hashes.length - processed.length);
  await storage.softDeleteItems(hashes);
  expect(remove).toHaveBeenCalledTimes(hashes.length);
  expect(await restart().getItem(processed[0])).toMatchObject({ isDeleted: true, version: 1 });
});

test('批量删除已提交后收到取消，仍清理所有对应附件', async () => {
  const database = new HistoryDatabase(async () => connection);
  const storage = new HistoryStorage(database);
  await storage.addItems([item('a'), item('b')]);
  const controller = new AbortController();
  const save = database.save.bind(database);
  jest.spyOn(database, 'save').mockImplementationOnce(async (...args) => {
    await save(...args);
    controller.abort();
  });
  const remove = jest.spyOn(HistoryStorage, 'deleteHistoryFile').mockResolvedValue(true);
  await storage.physicalDeleteItems(['a', 'b'], controller.signal);
  expect(remove).toHaveBeenCalledTimes(2);
  expect(await restart().getCount()).toBe(0);
});

test('大批历史读取可以在复制记录期间取消，下一次读取复用已加载的历史', async () => {
  jest.useRealTimers();
  const database = new HistoryDatabase(async () => connection);
  const storage = new HistoryStorage(database);
  const load = jest.spyOn(database, 'load');
  await storage.addItems(Array.from({ length: 512 }, (_, i) => item(String(i))));
  const controller = new AbortController();
  const reading = storage.getAllItemsIncludingDeleted(controller.signal);
  setTimeout(() => controller.abort(), 0);
  await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
  expect(await storage.getCount()).toBe(512);
  expect(load).toHaveBeenCalledTimes(1);
});

test('软删除全部处理后在最终写盘期间取消，返回成功', async () => {
  const database = new HistoryDatabase(async () => connection);
  const storage = new HistoryStorage(database);
  await storage.addItem(item('done'));
  const controller = new AbortController();
  const save = database.save.bind(database);
  jest.spyOn(database, 'save').mockImplementationOnce(async (...args) => {
    controller.abort();
    await save(...args);
  });
  await expect(storage.softDeleteItems(['done'], controller.signal)).resolves.toBeUndefined();
  expect(await restart().getItem('done')).toMatchObject({ isDeleted: true, version: 1 });
});

function cancelAfterFirstWrite(controller: AbortController) {
  const run = connection.runAsync.bind(connection);
  return jest.spyOn(connection, 'runAsync').mockImplementationOnce(async (...args) => {
    await run(...args);
    controller.abort();
  });
}

test('远端合并中途取消会回滚写入，不通知列表，重试可提交整批记录', async () => {
  const storage = restart();
  await storage.addItem(item('old'));
  const notify = jest.fn();
  storage.setOnChangeCallback(notify);
  const records = [item('a'), item('b')];
  const controller = new AbortController();
  const writes = cancelAfterFirstWrite(controller);

  await expect(storage.mergeRemoteHistory(records, controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(writes).toHaveBeenCalledTimes(1);
  expect(notify).not.toHaveBeenCalled();
  expect(await storage.getCount()).toBe(1);
  expect(await restart().getItem('old')).not.toBeNull();

  await storage.mergeRemoteHistory(records, new AbortController().signal);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(await restart().getCount()).toBe(3);
});

test('最终游标写入后、提交前取消保留原游标和已合并的历史', async () => {
  const storage = restart();
  await storage.setLastSyncTime(100);
  await storage.mergeRemoteHistory([item('merged')], new AbortController().signal);
  const controller = new AbortController();
  cancelAfterFirstWrite(controller);

  await expect(storage.setLastSyncTime(200, controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  const saved = restart();
  expect(await saved.getLastSyncTime()).toBe(100);
  expect(await saved.getItem('merged')).not.toBeNull();
});

test('远端合并提交后才取消仍发布已保存的记录', async () => {
  const storage = restart();
  await storage.initialize();
  const notify = jest.fn();
  storage.setOnChangeCallback(notify);
  const controller = new AbortController();
  const transact = connection.withTransactionAsync.bind(connection);
  jest.spyOn(connection, 'withTransactionAsync').mockImplementationOnce(async (task) => {
    await transact(task);
    controller.abort();
  });

  await storage.mergeRemoteHistory([item('committed')], controller.signal);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(await restart().getItem('committed')).not.toBeNull();
});

test('事务中取消删除后停止后续写入，重试仍能删除已回滚的记录', async () => {
  const database = new HistoryDatabase(async () => connection);
  await database.load();
  await database.save([item('a'), item('b')], 100);
  const controller = new AbortController();
  const writes = cancelAfterFirstWrite(controller);

  await expect(database.save([], 200, controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(writes).toHaveBeenCalledTimes(1);
  expect(await restart().getCount()).toBe(2);
  expect(await database.getLastSyncTime()).toBe(100);

  await database.save([], 200);
  expect(await restart().getCount()).toBe(0);
  expect(await database.getLastSyncTime()).toBe(200);
});

function attachment(move: File['move']) {
  const fileUri = 'file:///cache/text.txt';
  jest.mocked(getHistoryFileDir).mockReturnValueOnce({ exists: true } as Directory);
  jest.mocked(File).mockImplementation((path) => {
    if (path === fileUri) {
      return { uri: fileUri, exists: true, move } as File;
    }
    return { uri: 'file:///history/text.txt', exists: false } as File;
  });
  return { ...item('attachment'), hasData: true, dataName: 'text.txt', fileUri };
}

test('附件移动完成后才持久化历史记录', async () => {
  const pending = Promise.withResolvers<void>();
  const storage = restart();
  await storage.initialize();
  const visible = new Set<string | undefined>();
  storage.setOnChangeCallback((items) => items.forEach((entry) => visible.add(entry.fileUri)));
  const adding = storage.addItem(attachment(() => pending.promise));
  await jest.runAllTimersAsync();
  expect(visible.size).toBe(0);
  expect(await restart().getItem('attachment')).toBeNull();
  pending.resolve();
  await adding;
  await jest.runAllTimersAsync();
  expect(visible).toContain('file:///history/text.txt');
  expect(await restart().getItem('attachment')).toMatchObject({
    fileUri: 'file:///history/text.txt',
  });
});

test('附件移动失败后重启只保留原有历史', async () => {
  const storage = restart();
  await storage.addItem(item('old'));
  const failed = attachment(async () => {
    throw new Error('move failed');
  });
  await expect(storage.addItem(failed)).rejects.toThrow('move failed');
  expect(await storage.getItem('attachment')).toBeNull();
  const restored = restart();
  expect(await restored.getItem('attachment')).toBeNull();
  expect(await restored.getItem('old')).toMatchObject({ text: 'old' });
});

test('并发设置相同的收藏目标只写入一次，取消收藏也不会反转或重复递增版本', async () => {
  const storage = restart();
  await storage.addItem(item('target'));
  await Promise.all([storage.setStarred(['target'], true), storage.setStarred(['target'], true)]);
  expect(await restart().getItem('target')).toMatchObject({
    starred: true,
    version: 1,
    syncStatus: HistorySyncStatus.NeedSync,
  });
  await storage.setStarred(['target'], false);
  await storage.setStarred(['target'], false);
  expect(await restart().getItem('target')).toMatchObject({ starred: false, version: 2 });
});

test('设置收藏保留仅本地状态，跳过已删除和不存在的记录', async () => {
  const storage = restart();
  await storage.addItem({ ...item('local'), syncStatus: HistorySyncStatus.LocalOnly });
  await storage.setStarred(['local'], true);
  expect(await storage.getItem('local')).toMatchObject({
    starred: true,
    syncStatus: HistorySyncStatus.LocalOnly,
  });
  await storage.softDeleteItem('local');
  const deleted = await storage.getItem('local');
  await storage.setStarred(['local'], false);
  expect(await storage.getItem('local')).toEqual(deleted);
  await expect(storage.setStarred(['missing'], true)).resolves.toBe(false);
});

test('批量修改在整批校验完成后只写盘一次，只通知变化的记录', async () => {
  const storage = restart();
  await storage.addItems([item('a'), { ...item('b'), tags: ['keep'], starred: true }]);
  const notify = jest.fn();
  storage.setOnChangeCallback(notify);
  const save = jest.spyOn(HistoryDatabase.prototype, 'save');
  try {
    const hashes = ['a', 'b'];
    const tags = Array.from({ length: 32 }, (_, i) => String(i));
    await expect(storage.editTags(hashes, tags, [])).rejects.toThrow();
    expect((await storage.getItem('a'))?.version).toBe(0);
    await storage.editTags(hashes, ['new'], []);
    expect(save).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ profileHash: 'a', tags: ['new'] }),
        expect.objectContaining({ profileHash: 'b', tags: ['keep', 'new'] }),
      ]),
      'update'
    );
    await storage.setStarred(hashes, true);
    expect(save).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenLastCalledWith(
      [expect.objectContaining({ profileHash: 'a', starred: true })],
      'update'
    );
    expect(await restart().getItem('b')).toMatchObject({ tags: ['keep', 'new'], version: 1 });
  } finally {
    save.mockRestore();
  }
});

test('标题和标签在一次事务中规范化并递增版本，重启后区分未知与清空', async () => {
  const storage = restart();
  const original = await storage.addItem(item('note'));
  await expect(storage.updateMetadata('note', { title: ' ' })).resolves.toBe(false);
  expect((await restart().getItem('note'))?.title).toBeUndefined();
  const tags = [' 工作 ', 'Work', 'work', 'e\u0301', 'é', '工作'];
  await storage.updateMetadata('note', { title: ' Cafe\u0301 ', tags });
  tags[0] = 'later';
  const expected = {
    title: 'Café',
    tags: ['Work', 'work', 'é', '工作'],
    text: original.text,
    lastAccessed: original.lastAccessed,
    version: 1,
    syncStatus: HistorySyncStatus.NeedSync,
  };
  expect(await restart().getItem('note')).toMatchObject(expected);
  await expect(storage.updateMetadata('note', expected)).resolves.toBe(false);
  await expect(storage.updateMetadata('note', { title: '\u0085\uFEFF　' })).resolves.toBe(false);
  expect(await storage.getItem('note')).toMatchObject(expected);
  await storage.updateMetadata('note', { title: '', tags: [] });
  expect(await restart().getItem('note')).toMatchObject({ title: '', tags: [], version: 2 });
});

test('本地未上传的记录保留 LocalOnly，非法编辑不会部分写入，软删除记录不可编辑', async () => {
  const storage = restart();
  await storage.addItem({ ...item('local'), syncStatus: HistorySyncStatus.LocalOnly });
  const title = '😀'.repeat(256);
  await storage.updateMetadata('local', { title, tags: ['😀'.repeat(64)] });
  const before = await storage.getItem('local');
  expect(before).toMatchObject({ version: 1, syncStatus: HistorySyncStatus.LocalOnly });
  for (const changes of [
    { title: title + 'x' },
    { title: 'bad\nname' },
    { title: '\ud800' },
    { title: 'other', tags: ['bad\u0000name'] },
    { tags: [' '] },
    { tags: ['x'.repeat(65)] },
    { tags: Array.from({ length: 33 }, (_, i) => String(i)) },
  ]) {
    await expect(storage.updateMetadata('local', changes)).rejects.toThrow();
  }
  expect(await restart().getItem('local')).toEqual(before);
  await storage.softDeleteItem('local');
  await expect(storage.updateMetadata('local', { title: 'changed' })).resolves.toBe(false);
});

test('服务器新支持的字段需重新拉取，游标和字段支持状态一起提交', async () => {
  const tagsOnly = { historyTags: true, historyTitle: false };
  const both = { historyTags: true, historyTitle: true };
  const storage = restart();
  await storage.setLastSyncTime(100);
  expect(await storage.getLastSyncTime(undefined, tagsOnly)).toBeNull();
  await storage.setLastSyncTime(200, undefined, tagsOnly);
  expect(await restart().getLastSyncTime(undefined, tagsOnly)).toBe(200);
  expect(await storage.getLastSyncTime(undefined, both)).toBeNull();
  await storage.setLastSyncTime(300, undefined, both);
  expect(await restart().getLastSyncTime(undefined, both)).toBe(300);
});
