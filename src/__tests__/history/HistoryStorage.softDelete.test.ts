import { createHistorySqlite } from '../../../test/helpers/historySqlite';
import { HistoryDatabase } from '../../storage/HistoryDatabase';
import { HistoryStorage } from '../../storage/HistoryStorage';
import { createHistoryItem, HistorySyncStatus } from '../../types/clipboard';

jest.mock('../../utils/fileStorage', () => ({
  initFileStorage: jest.fn(),
  deleteHistoryFileDir: jest.fn().mockResolvedValue(undefined),
  HISTORY_BASE_DIR: { uri: 'file:///history', exists: false },
}));
jest.mock('../../storage/ConfigStorage', () => ({
  configStorage: { getConfig: async () => ({ maxHistoryItems: 0 }) },
}));

const deletionCases = [
  { name: '单条', selected: ['a'], remove: (s: HistoryStorage) => s.softDeleteItem('a') },
  {
    name: '批量',
    selected: ['a', 'b'],
    remove: (s: HistoryStorage) => s.softDeleteItems(['a', 'b']),
  },
];

test.each(deletionCases)(
  '$name软删除写盘失败时保留附件，重试成功后只清理已删除记录的附件',
  async ({ selected, remove }) => {
    const { raw, connection } = await createHistorySqlite();
    const reopen = () =>
      new HistoryStorage(
        new HistoryDatabase(
          async () => connection,
          async () => []
        )
      );
    const records = ['a', 'b', 'c'].map((hash) =>
      createHistoryItem({
        type: 'File',
        text: hash,
        profileHash: hash,
        timestamp: 1,
        hasData: true,
        fileUri: `file:///history/File_${hash}/data`,
        syncStatus: HistorySyncStatus.Synced,
      })
    );
    const deleteFile = jest.spyOn(HistoryStorage, 'deleteHistoryFile').mockResolvedValue(true);
    try {
      const storage = reopen();
      await storage.addItems(records);
      await connection.execAsync('PRAGMA query_only = ON');
      await expect(remove(storage)).rejects.toThrow(/readonly/i);
      expect(deleteFile).not.toHaveBeenCalled();
      await connection.execAsync('PRAGMA query_only = OFF');
      const restarted = reopen();
      for (const item of records) {
        expect(await restarted.getItem(item.profileHash)).toEqual(item);
      }

      await remove(restarted);
      expect(deleteFile.mock.calls.map(([, hash]) => hash).sort()).toEqual(selected);
      const saved = reopen();
      for (const item of records) {
        const record = await saved.getItem(item.profileHash);
        if (selected.includes(item.profileHash)) {
          expect(record).toMatchObject({
            isDeleted: true,
            version: 1,
            syncStatus: HistorySyncStatus.NeedSync,
          });
          expect(record?.fileUri).toBeUndefined();
        } else {
          expect(record).toEqual(item);
        }
      }
    } finally {
      deleteFile.mockRestore();
      raw.close();
    }
  }
);

test.each(deletionCases)('$name软删除提交期间重新添加同一附件时保留文件', async ({ remove }) => {
  const { raw, connection } = await createHistorySqlite();
  const database = new HistoryDatabase(
    async () => connection,
    async () => []
  );
  const storage = new HistoryStorage(database);
  const item = createHistoryItem({
    type: 'File',
    profileHash: 'a',
    text: 'a',
    timestamp: 1,
    hasData: true,
    fileUri: 'file:///history/File-a/data',
  });
  const deleteFile = jest.spyOn(HistoryStorage, 'deleteHistoryFile').mockResolvedValue(true);
  try {
    await storage.addItem(item);
    const save = database.save.bind(database);
    let pendingAdd: ReturnType<HistoryStorage['addItemWithAttachment']> | undefined;
    jest.spyOn(database, 'save').mockImplementationOnce(async (...args) => {
      pendingAdd = storage.addItemWithAttachment(item, async () => 'file:///history/File-a/data');
      await save(...args);
    });
    await remove(storage);
    await expect(pendingAdd).resolves.toMatchObject({ isDeleted: false, fileUri: item.fileUri });
    expect(deleteFile).not.toHaveBeenCalled();
  } finally {
    deleteFile.mockRestore();
    raw.close();
  }
});

test('批量软删除提交后让出事件循环，期间取消仍清理已提交的整批附件', async () => {
  const { raw, connection } = await createHistorySqlite();
  const storage = new HistoryStorage(
    new HistoryDatabase(
      async () => connection,
      async () => []
    )
  );
  const records = Array.from({ length: 64 }, (_, index) =>
    createHistoryItem({
      type: 'File',
      profileHash: String(index),
      timestamp: 1,
      text: '',
      hasData: true,
    })
  );
  const controller = new AbortController();
  let countAtCancel = 0;
  const deleteFile = jest.spyOn(HistoryStorage, 'deleteHistoryFile').mockResolvedValue(true);
  const cancelled = new Promise<void>((resolve) => {
    deleteFile.mockImplementationOnce(async () => {
      setTimeout(() => {
        countAtCancel = deleteFile.mock.calls.length;
        controller.abort();
        resolve();
      }, 0);
      return true;
    });
  });
  try {
    await storage.addItems(records);
    await Promise.all([
      storage.softDeleteItems(
        records.map((item) => item.profileHash),
        controller.signal
      ),
      cancelled,
    ]);
    expect(countAtCancel).toBeGreaterThan(0);
    expect(countAtCancel).toBeLessThan(records.length);
    expect(deleteFile).toHaveBeenCalledTimes(records.length);
  } finally {
    deleteFile.mockRestore();
    raw.close();
  }
});

test.each([true, false])(
  '提交软删除时下载等待写回路径，删除提交成功=%s',
  async (commitDeletion) => {
    const { raw, connection } = await createHistorySqlite();
    const database = new HistoryDatabase(
      async () => connection,
      async () => []
    );
    const storage = new HistoryStorage(database);
    const downloaded = 'file:///history/File-a/data';
    try {
      await storage.addItem(
        createHistoryItem({
          type: 'File',
          profileHash: 'a',
          text: 'a',
          timestamp: 1,
          hasData: true,
        })
      );
      const save = database.save.bind(database);
      let pendingDownload: Promise<void> | undefined;
      jest.spyOn(database, 'save').mockImplementationOnce(async (...args) => {
        pendingDownload = storage.updateItem('a', { fileUri: downloaded });
        if (!commitDeletion) {
          throw new Error('write failed');
        }
        await save(...args);
      });
      const deleting = storage.softDeleteItems(['a']);
      if (commitDeletion) {
        await deleting;
        await expect(pendingDownload).rejects.toMatchObject({ name: 'AbortError' });
        expect((await storage.getItem('a'))?.fileUri).toBeUndefined();
      } else {
        await expect(deleting).rejects.toThrow('write failed');
        await expect(pendingDownload).resolves.toBeUndefined();
        expect(await storage.getItem('a')).toMatchObject({ isDeleted: false, fileUri: downloaded });
      }
    } finally {
      raw.close();
    }
  }
);

test.each(['ack', 'merge'])('服务器确认软删除时保留正在重新添加的附件，入口 %s', async (source) => {
  const { raw, connection } = await createHistorySqlite();
  const storage = new HistoryStorage(
    new HistoryDatabase(
      async () => connection,
      async () => []
    )
  );
  const item = createHistoryItem({
    type: 'File',
    profileHash: 'a',
    text: 'a',
    timestamp: 1,
    hasData: true,
  });
  const deleteFile = jest.spyOn(HistoryStorage, 'deleteHistoryFile').mockResolvedValue(true);
  const signal = new AbortController().signal;
  try {
    await storage.addItem(item);
    const restored = await storage.addItemWithAttachment(item, async () => {
      await storage.softDeleteItem('a');
      const tombstone = (await storage.getItem('a'))!;
      const confirmed = { ...tombstone, syncStatus: HistorySyncStatus.Synced };
      if (source === 'ack') {
        expect(
          await storage.tryApplySyncResponse(
            tombstone,
            { isDeleted: true, syncStatus: HistorySyncStatus.Synced },
            signal
          )
        ).toBe(true);
      } else {
        await storage.mergeRemoteHistory([confirmed], signal);
      }
      expect(await storage.getItem('a')).toMatchObject({
        isDeleted: true,
        syncStatus: HistorySyncStatus.Synced,
      });
      return 'file:///history/File-a/data';
    });
    expect(restored.isDeleted).toBe(false);
    expect(deleteFile).not.toHaveBeenCalled();
  } finally {
    deleteFile.mockRestore();
    raw.close();
  }
});

test('同步返回 404 后，软删除记录不占用可见记录名额并按删除时间过期', async () => {
  const { raw, connection } = await createHistorySqlite();
  const storage = new HistoryStorage(
    new HistoryDatabase(
      async () => connection,
      async () => []
    )
  );
  const day = 24 * 60 * 60 * 1000;
  const createdAt = Date.now();
  const deletedAt = createdAt + 10 * day;
  const clock = jest.spyOn(Date, 'now').mockReturnValue(createdAt);
  try {
    await storage.addItems(
      ['older', 'deleted', 'newer'].map((hash, index) =>
        createHistoryItem({
          type: 'Text',
          text: hash,
          profileHash: hash,
          timestamp: createdAt - 3 + index,
          hasData: false,
          syncStatus: HistorySyncStatus.LocalOnly,
        })
      )
    );
    clock.mockReturnValue(deletedAt);
    await storage.softDeleteItem('deleted');
    const deleted = (await storage.getItem('deleted'))!;
    await storage.tryApplySyncResponse(
      deleted,
      { syncStatus: HistorySyncStatus.LocalOnly },
      new AbortController().signal
    );

    await expect(storage.cleanupByCount(2)).resolves.toBe(0);
    await expect(storage.cleanupByCount(1)).resolves.toBe(1);
    await expect(storage.getItem('older')).resolves.toBeNull();
    await expect(storage.getItem('newer')).resolves.toMatchObject({ isDeleted: false });
    await expect(storage.getItem('deleted')).resolves.toMatchObject({
      isDeleted: true,
      syncStatus: HistorySyncStatus.LocalOnly,
    });

    clock.mockReturnValue(deletedAt + 29 * day);
    await expect(storage.cleanupExpiredSoftDeletes()).resolves.toBe(0);
    clock.mockReturnValue(deletedAt + 31 * day);
    await expect(storage.cleanupExpiredSoftDeletes()).resolves.toBe(1);
    await expect(storage.getItem('deleted')).resolves.toBeNull();
  } finally {
    clock.mockRestore();
    raw.close();
  }
});
