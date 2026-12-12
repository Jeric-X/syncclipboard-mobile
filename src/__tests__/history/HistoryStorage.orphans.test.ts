import { posix } from 'node:path';
import { Directory, File, Paths } from 'expo-file-system';
import { moveAsync } from 'expo-file-system/legacy';
import { nativeCopyFile } from 'native-util';
import { downloadForStorage } from '@/services/client/StorageClient';
import { getAPIClient } from '@/services/ClientFactory';
import * as hashUtils from '@/utils/hash';
import { HistoryDatabase } from '@/storage/HistoryDatabase';
import { HistoryStorage, historyStorage } from '@/storage/HistoryStorage';
import { historyService } from '@/services/history/HistoryService';
import { createHistoryItem } from '@/types/clipboard';
import { HISTORY_BASE_DIR, prepareTempFilePath } from '@/utils/fileStorage';
import { createHistorySqlite } from '../../../test/helpers/historySqlite';

jest.mock('expo-crypto', () => ({ randomUUID: jest.requireActual('node:crypto').randomUUID }));
jest.mock('@/services/ClientFactory', () => ({ getAPIClient: jest.fn() }));
jest.mock('@/services/history/HistoryTransferQueue', () => ({}));
jest.mock('@/storage', () => jest.requireActual('@/storage/HistoryStorage'));
jest.mock('@/storage/ConfigStorage', () => ({ configStorage: { getConfig: async () => ({}) } }));
jest.mock('@/utils/fileStorage', () => ({
  HISTORY_BASE_DIR: {
    uri: 'file:///data/user/0/My%20App/files/clipboards/history/',
    exists: true,
    list: jest.fn(),
  },
  initFileStorage: jest.fn(),
  deleteHistoryFileDir: jest.fn().mockResolvedValue(undefined),
  prepareTempFilePath: jest.fn(),
  getHistoryFileDir: (type: string, hash: string) => ({
    exists: true,
    uri: `file:///data/user/0/My%20App/files/clipboards/history/${type}-${hash}/`,
  }),
}));

Object.assign(Paths, { normalize: posix.normalize });

function directory(name: string) {
  return Object.assign(Object.create(Directory.prototype), {
    name,
    uri: HISTORY_BASE_DIR.uri + name + '/',
    list: jest.fn(),
    delete: jest.fn(),
  });
}

function mockAttachmentFiles(bytes: Map<string, string>) {
  function uriOf(...parts: (string | Directory | File)[]) {
    return parts
      .map((part) => (typeof part === 'string' ? part : part.uri).replace(/\/$/, ''))
      .join('/');
  }
  Object.assign(Paths, {
    join: uriOf,
    info: (uri: string) => ({ exists: bytes.has(uri) }),
  });
  jest.mocked(prepareTempFilePath).mockImplementation((name) => 'file:///cache/' + name);
  jest.mocked(moveAsync).mockImplementation(async ({ from, to }) => {
    bytes.set(to, bytes.get(from)!);
    bytes.delete(from);
  });
  jest.mocked(File).mockImplementation((base, ...parts) => {
    const uri = uriOf(base, ...parts);
    return {
      uri,
      get exists() {
        return bytes.has(uri);
      },
      delete() {
        bytes.delete(uri);
      },
    } as File;
  });
  jest.mocked(Directory).mockImplementation((base, ...parts) => {
    const uri = uriOf(base, ...parts);
    return {
      uri,
      exists: true,
      create: jest.fn(),
      delete() {
        for (const path of bytes.keys()) {
          if (path.startsWith(uri + '/')) {
            bytes.delete(path);
          }
        }
      },
    } as unknown as Directory;
  });
}

const defaultFile = jest.mocked(File).getMockImplementation()!;
const defaultDirectory = jest.mocked(Directory).getMockImplementation()!;
afterEach(() => {
  jest.restoreAllMocks();
  jest.mocked(File).mockReset().mockImplementation(defaultFile);
  jest.mocked(Directory).mockReset().mockImplementation(defaultDirectory);
});

test('重启时回收已移除记录的附件，保留已引用、未识别的目录和普通文件', async () => {
  const { connection } = await createHistorySqlite();
  const db = new HistoryDatabase(
    async () => connection,
    async () => []
  );
  await db.load();
  const keptHash = 'a'.repeat(64);
  const deletedHash = 'b'.repeat(64);
  const kept = directory('Image-' + keptHash.toUpperCase());
  const linked = directory('File-' + 'c'.repeat(64));
  const orphan = directory('Group-' + deletedHash);
  const softDeletedHash = 'd'.repeat(64);
  const softDeleted = directory('File-' + softDeletedHash);
  const unknown = directory('File-backup');
  const legacy = directory('Image');
  const looseFile = Object.assign(Object.create(File.prototype), {
    name: orphan.name,
    delete: jest.fn(),
  });
  jest
    .mocked(HISTORY_BASE_DIR.list)
    .mockReturnValue([kept, linked, orphan, softDeleted, unknown, legacy, looseFile]);
  const item = createHistoryItem({
    type: 'Image',
    profileHash: keptHash,
    timestamp: 1,
    text: '',
    hasData: true,
    fileUri: 'FILE:///data/data/My%20App/files/clipboards/history/./' + linked.name + '/100%.png',
  });
  const external = {
    ...item,
    profileHash: 'f'.repeat(64),
    fileUri: 'file:///Downloads/backup/clipboards/history/' + orphan.name + '/backup.zip',
  };
  await db.save([item, external, { ...item, type: 'Group', profileHash: deletedHash }]);
  await db.save([
    item,
    external,
    { ...item, type: 'File', profileHash: softDeletedHash, isDeleted: true, fileUri: undefined },
  ]);
  const storage = new HistoryStorage(new HistoryDatabase(async () => connection));
  await storage.initialize();
  await storage.getCount(); // 排在启动清理之后
  expect(orphan.delete).toHaveBeenCalledTimes(1);
  expect(softDeleted.delete).toHaveBeenCalledTimes(1);
  expect(await storage.getItem(softDeletedHash)).toMatchObject({ isDeleted: true });
  for (const entry of [kept, linked, unknown, legacy, looseFile]) {
    expect(entry.delete).not.toHaveBeenCalled();
  }
  expect(kept.list).not.toHaveBeenCalled();
});

test('本地附件复制期间发起清理，保存后仍保留附件目录', async () => {
  const { connection } = await createHistorySqlite();
  const storage = new HistoryStorage(
    new HistoryDatabase(
      async () => connection,
      async () => []
    )
  );
  jest
    .spyOn(historyStorage, 'addItemWithAttachment')
    .mockImplementation(storage.addItemWithAttachment.bind(storage));
  jest.mocked(HISTORY_BASE_DIR.list).mockReturnValue([]);
  await storage.initialize();
  await storage.getCount();
  const hash = 'd'.repeat(64);
  const target = directory('Image-' + hash);
  const bytes = new Map<string, string>();
  mockAttachmentFiles(bytes);
  let started!: () => void;
  let resume!: () => void;
  const copying = new Promise<void>((resolve) => {
    started = resolve;
  });
  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });
  jest.mocked(nativeCopyFile).mockImplementationOnce(async (_, dest) => {
    started();
    await paused;
    bytes.set(dest, 'image');
  });
  const adding = historyService.addLocalContent({
    type: 'Image',
    profileHash: hash,
    timestamp: 1,
    text: '',
    hasData: true,
    fileUri: 'file:///cache/image.png',
    fileName: 'image.png',
  });
  await copying;
  jest.mocked(HISTORY_BASE_DIR.list).mockReturnValue([target]);
  const cleaning = storage.cleanupOrphanedData();
  try {
    expect(await cleaning).toBe(0);
    expect(await storage.getCount()).toBe(0);
  } finally {
    resume();
    await adding;
  }
  expect(bytes.get((await storage.getItem(hash))!.fileUri!)).toBe('image');
  expect(await storage.cleanupOrphanedData()).toBe(0);
  expect(target.delete).not.toHaveBeenCalled();
});

test('同目录并发写入各自释放保护，失败的最后一次写入可在下次清理时回收', async () => {
  const { connection } = await createHistorySqlite();
  const storage = new HistoryStorage(
    new HistoryDatabase(
      async () => connection,
      async () => []
    )
  );
  jest.mocked(HISTORY_BASE_DIR.list).mockReturnValue([]);
  await storage.initialize();
  await storage.getCount();
  const hash = 'e'.repeat(64);
  const target = directory('File-' + hash);
  const item = createHistoryItem({
    type: 'File',
    profileHash: hash,
    timestamp: 1,
    text: '',
    hasData: true,
  });
  let fail!: (error: Error) => void;
  const delayed = new Promise<string>((_, reject) => {
    fail = reject;
  });
  const writing = storage.addItemWithAttachment(item, () => delayed);
  await expect(
    storage.addItemWithAttachment(item, async () => {
      throw new Error('copy failed');
    })
  ).rejects.toThrow('copy failed');
  jest.mocked(HISTORY_BASE_DIR.list).mockReturnValue([target]);
  expect(await storage.cleanupOrphanedData()).toBe(0);
  fail(new Error('cancelled'));
  await expect(writing).rejects.toThrow('cancelled');
  expect(await storage.cleanupOrphanedData()).toBe(1);
  expect(target.delete).toHaveBeenCalledTimes(1);
});

test('批量清理中途取消时保留后续目录', async () => {
  const { connection } = await createHistorySqlite();
  const storage = new HistoryStorage(
    new HistoryDatabase(
      async () => connection,
      async () => []
    )
  );
  jest.mocked(HISTORY_BASE_DIR.list).mockReturnValue([]);
  await storage.initialize();
  await storage.getCount();
  const entries = Array.from({ length: 256 }, (_, index) =>
    directory('File-' + index.toString(16).padStart(64, '0'))
  );
  jest.mocked(HISTORY_BASE_DIR.list).mockReturnValue(entries);
  const controller = new AbortController();
  entries[0].delete.mockImplementation(() => {
    setTimeout(() => controller.abort(), 0);
  });
  await expect(storage.cleanupOrphanedData(controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(entries[0].delete).toHaveBeenCalledTimes(1);
  expect(entries[255].delete).not.toHaveBeenCalled();
});

test.each([false, true])('下载命中缓存时保护实际目录，使用旧记录路径=%s', async (legacyPath) => {
  const { raw, connection } = await createHistorySqlite();
  const storage = new HistoryStorage(
    new HistoryDatabase(
      async () => connection,
      async () => []
    )
  );
  jest.mocked(HISTORY_BASE_DIR.list).mockReturnValue([]);
  const hash = 'a'.repeat(64);
  const ownerHash = legacyPath ? 'b'.repeat(64) : hash;
  const uri = HISTORY_BASE_DIR.uri + 'Image-' + ownerHash + '/cached.png';
  const record = createHistoryItem({
    type: 'Image',
    text: 'cached.png',
    timestamp: 1,
    hasData: true,
    profileHash: hash,
    fileUri: uri,
  });
  await storage.addItem(record);
  if (legacyPath) {
    await storage.addItem({ ...record, profileHash: ownerHash });
  }
  jest.spyOn(historyService, 'getItem').mockImplementation(storage.getItem.bind(storage));
  jest.spyOn(historyService, 'addItem').mockImplementation(storage.addItem.bind(storage));
  jest
    .spyOn(historyStorage, 'withPendingAttachment')
    .mockImplementation(storage.withPendingAttachment.bind(storage));
  const deleteFile = jest.spyOn(HistoryStorage, 'deleteHistoryFile').mockResolvedValue(true);
  const downloadFile = jest.fn();
  jest
    .mocked(getAPIClient)
    .mockResolvedValue({ downloadFile } as unknown as Awaited<ReturnType<typeof getAPIClient>>);
  jest.spyOn(hashUtils, 'calculateFileHash').mockImplementationOnce(async () => {
    await storage.softDeleteItem(ownerHash);
    expect(await storage.getItem(ownerHash)).toMatchObject({ isDeleted: true });
    return 'image-bytes';
  });
  const bytes = new Map([[uri, 'cached image']]);
  mockAttachmentFiles(bytes);
  jest.mocked(nativeCopyFile).mockImplementation(async (src, dest) => {
    bytes.set(dest, bytes.get(src)!);
  });
  try {
    const result = await downloadForStorage({
      type: 'Image',
      text: 'cached.png',
      fileName: 'cached.png',
      profileHash: hash,
      hasData: true,
    });
    expect(hashUtils.calculateFileHash).toHaveBeenCalledWith(uri, undefined);
    expect(downloadFile).not.toHaveBeenCalled();
    expect(deleteFile).not.toHaveBeenCalled();
    expect(result.fileUri).toBe(uri);
    expect(bytes.get(uri)).toBe('cached image');
    expect(await storage.getItem(hash)).toMatchObject({
      isDeleted: false,
      fileUri: result.fileUri,
    });
  } finally {
    raw.close();
  }
});

test('软删除后迟到的下载不写回路径，重启时回收残留目录', async () => {
  const { raw, connection } = await createHistorySqlite();
  const reopen = () =>
    new HistoryStorage(
      new HistoryDatabase(
        async () => connection,
        async () => []
      )
    );
  const storage = reopen();
  const hash = 'f'.repeat(64);
  const late = directory('File-' + hash);
  jest.mocked(HISTORY_BASE_DIR.list).mockReturnValue([]);
  try {
    await storage.addItem(
      createHistoryItem({ type: 'File', profileHash: hash, text: '', timestamp: 1, hasData: true })
    );
    await storage.softDeleteItems([hash]);
    jest.mocked(HISTORY_BASE_DIR.list).mockReturnValue([late]);
    await expect(
      storage.updateItem(hash, { fileUri: late.uri + 'late.zip' })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(late.delete).not.toHaveBeenCalled();
    const restarted = reopen();
    await restarted.initialize();
    const record = await restarted.getItem(hash);
    expect(record).toMatchObject({ isDeleted: true });
    expect(record?.fileUri).toBeUndefined();
    expect(late.delete).toHaveBeenCalledTimes(1);
  } finally {
    raw.close();
  }
});

test.each(['local', 'download', 'shared'] as const)(
  '附件入库仅复用当前记录登记的文件：%s',
  async (entry) => {
    const { raw, connection } = await createHistorySqlite();
    const storage = new HistoryStorage(
      new HistoryDatabase(
        async () => connection,
        async () => []
      )
    );
    jest.mocked(HISTORY_BASE_DIR.list).mockReturnValue([]);
    jest
      .spyOn(historyStorage, 'addItemWithAttachment')
      .mockImplementation(storage.addItemWithAttachment.bind(storage));
    jest.spyOn(historyService, 'getItem').mockImplementation(storage.getItem.bind(storage));
    jest.spyOn(historyService, 'addItem').mockImplementation(storage.addItem.bind(storage));
    const hash = 'a'.repeat(64);
    const content = {
      type: 'File' as const,
      text: '',
      profileHash: hash,
      fileName: 'data.pdf',
      hasData: true,
    };
    const targetUri = HISTORY_BASE_DIR.uri + 'File-' + hash + '/data.pdf';
    const sourceUri = 'file:///cache/picked.pdf';
    const bytes = new Map([
      [targetUri, 'part'],
      [sourceUri, 'complete file'],
    ]);
    mockAttachmentFiles(bytes);
    const copy = jest.mocked(nativeCopyFile).mockImplementation(async (src, dest) => {
      bytes.set(dest, bytes.get(src)!);
    });
    const downloadFile = jest.fn(async () => sourceUri);
    jest
      .mocked(getAPIClient)
      .mockResolvedValue({ downloadFile } as unknown as Awaited<ReturnType<typeof getAPIClient>>);
    try {
      if (entry === 'shared') {
        await storage.addItems([
          createHistoryItem({
            type: 'File',
            text: '',
            timestamp: 1,
            hasData: true,
            profileHash: 'b'.repeat(64),
            fileUri: targetUri,
          }),
        ]);
      }
      if (entry === 'local') {
        copy.mockImplementationOnce(async (_, dest) => {
          bytes.set(dest, 'partial copy');
          throw new Error('copy interrupted');
        });
        await expect(
          historyService.addLocalContent({ ...content, fileUri: sourceUri })
        ).rejects.toThrow('copy interrupted');
        expect(await storage.getItem(hash)).toBeNull();
        expect(bytes.size).toBe(2);
      }
      const stored =
        entry === 'local'
          ? await historyService.addLocalContent({ ...content, fileUri: sourceUri })
          : await downloadForStorage(content);
      expect(bytes.get(stored.fileUri!)).toBe('complete file');
      expect(bytes.get(targetUri)).toBe('part');
      expect(stored.fileUri).not.toBe(targetUri);
      expect((await storage.getItem(hash))?.fileUri).toBe(stored.fileUri);
      const copies = copy.mock.calls.length;
      const moves = jest.mocked(moveAsync).mock.calls.length;
      const reused = await historyService.addLocalContent(content);
      expect(reused.fileUri).toBe(stored.fileUri);
      expect(copy).toHaveBeenCalledTimes(copies);
      expect(moveAsync).toHaveBeenCalledTimes(moves);
    } finally {
      raw.close();
    }
  }
);

test.each([false, true])(
  '移动期间取消后完成入库，数据库写入失败时恢复源文件：%s',
  async (failSave) => {
    const { raw, connection } = await createHistorySqlite();
    const reopen = () =>
      new HistoryStorage(
        new HistoryDatabase(
          async () => connection,
          async () => []
        )
      );
    const storage = reopen();
    const controller = new AbortController();
    const source = 'file:///cache/download';
    const bytes = new Map([[source, 'complete']]);
    mockAttachmentFiles(bytes);
    jest.mocked(HISTORY_BASE_DIR.list).mockReturnValue([]);
    const item = createHistoryItem({
      type: 'File',
      text: 'test',
      timestamp: 1,
      hasData: true,
      profileHash: 'abc',
      dataName: 'file',
      fileUri: source,
    });
    try {
      await storage.addItem({ ...item, profileHash: 'other', fileUri: undefined });
      jest.mocked(moveAsync).mockImplementationOnce(async ({ from, to }) => {
        controller.abort();
        bytes.set(to, bytes.get(from)!);
        bytes.delete(from);
      });
      if (failSave) {
        await connection.execAsync('PRAGMA query_only = ON');
        await expect(storage.addItem(item, controller.signal)).rejects.toThrow(/readonly/i);
        expect(bytes).toEqual(new Map([[source, 'complete']]));
        expect(await storage.getItem(item.profileHash)).toBeNull();
        return;
      }
      const saved = await storage.addItem(item, controller.signal);
      const stored = await reopen().getItem(item.profileHash);
      expect(stored?.fileUri).toBe(saved.fileUri);
      expect(bytes.get(stored!.fileUri!)).toBe('complete');
    } finally {
      raw.close();
    }
  }
);
