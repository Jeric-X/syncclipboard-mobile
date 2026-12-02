import AsyncStorage from '@react-native-async-storage/async-storage';
import { HistoryDatabase, type HistorySqlConnection } from '../storage/HistoryDatabase';
import { createHistorySqlite } from '../../test/helpers/historySqlite';
import { HistoryStorage } from '../storage/HistoryStorage';
import { createHistoryItem, HistorySyncStatus } from '../types/clipboard';
import { STORAGE_KEYS } from '../types/storage';
import { loadLegacyHistory, readLegacyHistoryChunks } from '../storage/legacyHistory';

let connection: HistorySqlConnection;
const mockValues = new Map<string, string>();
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
jest.mock('../utils/fileStorage', () => ({
  getHistoryFileDir: jest.fn(),
  initFileStorage: jest.fn().mockResolvedValue(undefined),
  HISTORY_BASE_DIR: { exists: false },
}));
jest.mock('../storage/ConfigStorage', () => ({
  configStorage: { getConfig: async () => ({ maxHistoryItems: 0 }) },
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
  jest.clearAllMocks();
  jest.useFakeTimers();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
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

test('整理落盘期间的本地收藏等待同一把存储锁，随后正常通知', async () => {
  const db = new HistoryDatabase(async () => connection);
  const storage = new HistoryStorage(db);
  await storage.addItem(item('overlap'));
  jest.runOnlyPendingTimers();
  const notify = jest.fn();
  storage.setOnChangeCallback(notify);

  let started!: () => void;
  const writing = new Promise<void>((resolve) => {
    started = resolve;
  });
  let release!: () => void;
  const pause = new Promise<void>((resolve) => {
    release = resolve;
  });
  const save = db.save.bind(db);
  jest.spyOn(db, 'save').mockImplementationOnce(async (...args) => {
    started();
    await pause;
    return save(...args);
  });

  const organizing = storage.convertToLocalRecords();
  await writing;
  const editing = storage.toggleStar('overlap');
  try {
    await Promise.resolve();
    expect(db.save).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalled();
  } finally {
    release();
    await Promise.all([organizing, editing]);
  }
  jest.runOnlyPendingTimers();
  expect(await storage.getItem('overlap')).toMatchObject({
    starred: true,
    syncStatus: HistorySyncStatus.LocalOnly,
  });
  expect(notify).toHaveBeenCalledWith([expect.objectContaining({ starred: true })], 'update');
});

test('整理已取消时保留原本会被数量清理的本地记录', async () => {
  const db = new HistoryDatabase(async () => connection);
  const storage = new HistoryStorage(db);
  await storage.addItems(Array.from({ length: 12 }, (_, index) => item(String(index))));
  storage.setMaxHistorySize(10);
  const controller = new AbortController();
  const save = db.save.bind(db);
  jest.spyOn(db, 'save').mockImplementationOnce(async (...args) => {
    await save(...args);
    controller.abort();
  });
  await expect(storage.convertToLocalRecords(controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(await storage.getCount()).toBe(12);
});

test('批量合并从读取到保存使用同一个许可，期间的收藏随后提交', async () => {
  const storage = restart();
  await storage.addItem(item('same'));
  let started!: () => void;
  const reading = new Promise<void>((resolve) => {
    started = resolve;
  });
  let release!: () => void;
  const pause = new Promise<void>((resolve) => {
    release = resolve;
  });
  const merging = storage.applyHistoryChanges(async ([snapshot]) => {
    started();
    await pause;
    return {
      additions: [],
      updates: [
        {
          profileHash: snapshot.profileHash,
          updates: { version: 7, syncStatus: HistorySyncStatus.Synced },
        },
      ],
    };
  });
  await reading;
  const editing = storage.toggleStar('same');
  release();
  await Promise.all([merging, editing]);
  expect(await storage.getItem('same')).toMatchObject({
    version: 8,
    starred: true,
    syncStatus: HistorySyncStatus.NeedSync,
  });
});

test('一次合并将新增记录和软删除作为同一次数据库提交', async () => {
  const db = new HistoryDatabase(async () => connection);
  const storage = new HistoryStorage(db);
  const previous = await storage.addItem(item('old'));
  const save = jest.spyOn(db, 'save');
  await storage.applyHistoryChanges(async () => ({
    additions: [item('new')],
    updates: [{ profileHash: previous.profileHash, updates: { isDeleted: true } }],
  }));
  expect(save).toHaveBeenCalledTimes(1);
  expect(await restart().getItem('old')).toMatchObject({ isDeleted: true });
  expect(await restart().getItem('new')).toMatchObject({ text: 'new' });
});

test('等待存储锁时取消的删除不会提交或清理附件', async () => {
  const storage = restart();
  await storage.addItem(item('retained'));
  const controller = new AbortController();
  let release!: () => void;
  const pause = new Promise<void>((resolve) => {
    release = resolve;
  });
  const holding = storage.applyHistoryChanges(async () => {
    await pause;
    return { additions: [], updates: [] };
  });
  const remove = jest.spyOn(HistoryStorage, 'deleteHistoryFile');
  const plan = jest.fn(async () => ({
    additions: [],
    updates: [{ profileHash: 'retained', removeFile: true, updates: { isDeleted: true } }],
  }));
  const pending = storage.applyHistoryChanges(plan, controller.signal);
  controller.abort();
  release();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await holding;
  expect(plan).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  expect(await storage.getItem('retained')).toMatchObject({ isDeleted: false });
});

test('软删除保存失败时保留附件', async () => {
  const db = new HistoryDatabase(async () => connection);
  const storage = new HistoryStorage(db);
  const expected = await storage.addItem(item('disk-error'));
  const remove = jest.spyOn(HistoryStorage, 'deleteHistoryFile');
  jest.spyOn(db, 'save').mockRejectedValueOnce(new Error('disk full'));
  await expect(
    storage.updateItems([
      {
        profileHash: expected.profileHash,
        expected,
        removeFile: true,
        updates: { isDeleted: true, fileUri: undefined },
      },
    ])
  ).rejects.toThrow('disk full');
  expect(remove).not.toHaveBeenCalled();
  expect((await storage.getItem(expected.profileHash))?.isDeleted).toBe(false);
});

test('按旧快照合并远端删除时保留已编辑的记录和附件', async () => {
  const storage = restart();
  const before = await storage.addItem(item('merge-race'));
  const remove = jest.spyOn(HistoryStorage, 'deleteHistoryFile');
  await storage.toggleStar(before.profileHash);
  await storage.updateItems([
    {
      profileHash: before.profileHash,
      expected: before,
      removeFile: true,
      updates: { isDeleted: true, syncStatus: HistorySyncStatus.Synced },
    },
  ]);
  expect(remove).not.toHaveBeenCalled();
  expect(await storage.getItem(before.profileHash)).toMatchObject({
    isDeleted: false,
    starred: true,
    syncStatus: HistorySyncStatus.NeedSync,
  });
});

test('条件更新保留请求期间产生的本地修改和通知', async () => {
  const storage = restart();
  const saved = await storage.addItem(item('concurrent-edit'));
  const notify = jest.fn();
  storage.setOnChangeCallback(notify);
  await storage.toggleStar(saved.profileHash);
  await storage.updateItem(
    saved.profileHash,
    { starred: false, syncStatus: HistorySyncStatus.Synced },
    saved
  );
  jest.runOnlyPendingTimers();
  expect(await storage.getItem(saved.profileHash)).toMatchObject({
    starred: true,
    syncStatus: HistorySyncStatus.NeedSync,
  });
  expect(notify).toHaveBeenCalledWith(
    [expect.objectContaining({ starred: true, syncStatus: HistorySyncStatus.NeedSync })],
    'update'
  );
});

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
