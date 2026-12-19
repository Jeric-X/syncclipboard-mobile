import { posix } from 'node:path';
import { Directory, File, Paths } from 'expo-file-system';
import { nativeCopyFile } from 'native-util';
import { downloadRemoteClipboard } from '@/services/sync/ClipboardSyncActions';
import { clipboardSyncState } from '@/services/sync/SyncState';
import { configService } from '@/services/ConfigService';
import { DEFAULT_APP_CONFIG } from '@/types/storage';
import { downloadForStorage } from '@/services/client/StorageClient';
import { getAPIClient } from '@/services/ClientFactory';
import * as hashUtils from '@/utils/hash';
import { HistoryDatabase } from '@/storage/HistoryDatabase';
import { HistoryStorage, historyStorage } from '@/storage/HistoryStorage';
import { SyncClipboardClient } from '@/api/clients/SyncClipboardClient';
import {
  getHistorySyncService,
  resetHistorySyncService,
} from '@/services/history/HistorySyncService';
import {
  HistoryTransferQueue,
  resetHistoryTransferQueue,
} from '@/services/history/HistoryTransferQueue';
import type { IHistoryAPI } from '@/api/history';
import { historyService } from '@/services/history/HistoryService';
import { createHistoryItem } from '@/types/clipboard';
import { HISTORY_BASE_DIR, prepareHistoryFileUri } from '@/utils/fileStorage';
import { createHistorySqlite } from '../helpers/historySqlite';

jest.mock('@/services/ClientFactory', () => ({
  getAPIClient: jest.fn(),
  subscribeActiveClientChange: () => () => {},
}));
jest.mock('@/services/NetworkAutoSwitchService', () => ({
  networkAutoSwitchService: { ensureCurrentServer: jest.fn(async () => {}) },
}));
jest.mock('@/services/sync/RemoteClipboardMonitor', () => ({
  remoteClipboardMonitor: { addCallback: jest.fn() },
}));
jest.mock('@/services/clipboard/ClipboardMonitor', () => ({
  clipboardMonitor: { addCallback: jest.fn() },
}));
jest.mock('@/services/clipboard/LocalClipboard', () => ({}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'unique' }));
jest.mock('@/storage', () => jest.requireActual('@/storage/HistoryStorage'));
jest.mock('@/storage/ConfigStorage', () => ({ configStorage: { getConfig: async () => ({}) } }));
jest.mock('@/utils/fileStorage', () => ({
  getFileExtension: () => '.tmp',
  HISTORY_BASE_DIR: {
    uri: 'file:///data/user/0/My%20App/files/clipboards/history/',
    exists: true,
    list: jest.fn(),
  },
  initFileStorage: jest.fn(),
  deleteHistoryFileDir: jest.fn().mockResolvedValue(undefined),
  prepareTempFilePath: (name: string) => 'file:///cache/' + name,
  prepareHistoryFileUri: jest.fn(),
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
  jest
    .mocked(prepareHistoryFileUri)
    .mockImplementation(
      async (type, hash, name) => HISTORY_BASE_DIR.uri + type + '-' + hash + '/' + name
    );
  function uriOf(...parts: (string | Directory | File)[]) {
    return parts
      .map((part) => (typeof part === 'string' ? part : part.uri).replace(/\/$/, ''))
      .join('/');
  }
  jest.mocked(File).mockImplementation((base, ...parts) => {
    const uri = uriOf(base, ...parts);
    return {
      uri,
      get exists() {
        return bytes.has(uri);
      },
      get size() {
        return bytes.get(uri)?.length;
      },
      move(target: File) {
        if (bytes.has(target.uri)) {
          throw new Error('Target already exists');
        }
        bytes.set(target.uri, bytes.get(uri)!);
        bytes.delete(uri);
      },
      delete() {
        bytes.delete(uri);
      },
    } as File;
  });
}

const defaultFile = jest.mocked(File).getMockImplementation()!;
afterEach(() => {
  jest.restoreAllMocks();
  jest.mocked(nativeCopyFile).mockReset().mockResolvedValue(undefined);
  jest.mocked(File).mockReset().mockImplementation(defaultFile);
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

test('同一附件并发保存只复制一次，复制期间仍可清理和保存其他附件', async () => {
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
  const copy = jest.mocked(nativeCopyFile).mockImplementation(async (_, dest) => {
    if (!dest.startsWith(target.uri)) {
      bytes.set(dest, 'other');
      return;
    }
    started();
    await paused;
    bytes.set(dest, 'image');
  });
  const content = {
    type: 'Image' as const,
    profileHash: hash,
    timestamp: 1,
    text: '',
    hasData: true,
    fileUri: 'file:///cache/image.png',
    fileName: 'image.png',
  };
  const signal = new AbortController().signal;
  const onProgress = jest.fn();
  const adding = historyService.addLocalContent(content, signal, onProgress);
  await copying;
  expect(copy).toHaveBeenCalledWith(
    content.fileUri,
    target.uri + content.fileName,
    signal,
    onProgress
  );
  const cancelled = new AbortController();
  const cancelledWrite = expect(
    historyService.addLocalContent(content, cancelled.signal)
  ).rejects.toMatchObject({ name: 'AbortError' });
  cancelled.abort();
  await cancelledWrite;
  const waiting = historyService.addLocalContent(content);
  jest.mocked(HISTORY_BASE_DIR.list).mockReturnValue([target]);
  const cleaning = storage.cleanupOrphanedData();
  try {
    expect(await cleaning).toBe(0);
    expect(await storage.getCount()).toBe(0);
    const other = await historyService.addLocalContent({
      ...content,
      profileHash: 'b'.repeat(64),
      fileUri: 'file:///cache/other.png',
    });
    expect(bytes.get(other.fileUri!)).toBe('other');
    expect(copy).toHaveBeenCalledTimes(2);
  } finally {
    resume();
    await Promise.all([adding, waiting]);
  }
  expect(copy).toHaveBeenCalledTimes(2);
  expect((await waiting).fileUri).toBe((await adding).fileUri);
  expect(bytes.get((await storage.getItem(hash))!.fileUri!)).toBe('image');
  expect(await storage.cleanupOrphanedData()).toBe(0);
  expect(target.delete).not.toHaveBeenCalled();
});

test.each([
  ['复制后', undefined],
  ['事务中', undefined],
  ['复用时', 'existing'],
  ['原文件已丢失时', 'new'],
  ['旧绝对路径指向同一文件时', 'new'],
  ['同目录下仅其他文件被引用时', undefined],
  ['仅其他软删除记录引用时', undefined],
  ['其他未删除记录引用时', 'new'],
] as const)('%s取消导入，回滚记录且只清理未被有效记录引用的新附件', async (when, expectedBytes) => {
  const { connection } = await createHistorySqlite();
  const db = new HistoryDatabase(
    async () => connection,
    async () => []
  );
  const storage = new HistoryStorage(db);
  jest
    .spyOn(historyStorage, 'addItemWithAttachment')
    .mockImplementation(storage.addItemWithAttachment.bind(storage));
  jest.mocked(HISTORY_BASE_DIR.list).mockReturnValue([]);
  const hash = 'a'.repeat(64);
  const target = directory('Image-' + hash).uri + 'photo.png';
  const bytes = new Map<string, string>();
  mockAttachmentFiles(bytes);
  const reuse = when === '复用时';
  const hadPath = reuse || when === '原文件已丢失时';
  if (reuse) {
    bytes.set(target, 'existing');
  }
  const item = createHistoryItem({
    type: 'Image',
    profileHash: hash,
    timestamp: 1,
    text: '',
    hasData: true,
    dataName: 'photo.png',
    fileUri: hadPath ? target : undefined,
  });
  if (when === '旧绝对路径指向同一文件时') {
    item.fileUri = decodeURIComponent(target.replace('file:///data/user/0/', '/data/data/'));
  }
  if (when === '同目录下仅其他文件被引用时') {
    item.fileUri = target.replace('photo.png', 'other.png');
  }
  const records = [item];
  if (when === '仅其他软删除记录引用时' || when === '其他未删除记录引用时') {
    records.push({
      ...item,
      profileHash: 'b'.repeat(64),
      fileUri: target,
      isDeleted: when === '仅其他软删除记录引用时',
    });
  }
  await db.load();
  await db.save(records);
  const before = await storage.getItem(hash);
  const controller = new AbortController();
  jest.mocked(nativeCopyFile).mockImplementation(async (_, dest) => {
    bytes.set(dest, 'new');
    if (when === '复制后') {
      controller.abort();
    }
  });
  const write = connection.runAsync.bind(connection);
  jest.spyOn(connection, 'runAsync').mockImplementationOnce(async (...args) => {
    await write(...args);
    controller.abort();
  });
  const content = { ...item, fileName: 'photo.png', fileUri: 'file:///cache/photo.png' };
  await expect(historyService.addLocalContent(content, controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect((await storage.getItem(hash))?.version).toBe(before?.version);
  expect(bytes.get(target)).toBe(expectedBytes);
});

test('导入取消并回收附件后，等待同一目标的下载才开始写入', async () => {
  const { connection } = await createHistorySqlite();
  const storage = new HistoryStorage(
    new HistoryDatabase(
      async () => connection,
      async () => []
    )
  );
  jest.spyOn(HistoryStorage, 'getInstance').mockReturnValue(storage);
  jest
    .spyOn(historyStorage, 'addItemWithAttachment')
    .mockImplementation(storage.addItemWithAttachment.bind(storage));
  jest.mocked(HISTORY_BASE_DIR.list).mockReturnValue([]);
  const hash = 'a'.repeat(64);
  const bytes = new Map<string, string>();
  mockAttachmentFiles(bytes);
  const item = createHistoryItem({
    type: 'File',
    profileHash: hash,
    timestamp: 1,
    text: 'doc',
    hasData: true,
    dataName: 'doc',
  });
  await storage.addItem(item);
  const queue = new HistoryTransferQueue();
  const writes: string[] = [];
  const downloadData: IHistoryAPI['downloadData'] = async (_, uri) => {
    writes.push(bytes.get(uri) ?? 'empty');
    bytes.set(uri, 'download');
    return uri;
  };
  queue.setHistoryAPI({ downloadData } as IHistoryAPI);
  const controller = new AbortController();
  let transfer!: Promise<unknown>;
  jest.mocked(nativeCopyFile).mockImplementation(async (_, dest) => {
    bytes.set(dest, 'import');
    transfer = queue.enqueue('File-' + hash, 'download', 'doc', {}).task.awaiter;
    await storage.getCount();
    controller.abort();
  });
  await expect(
    historyService.addLocalContent(
      { ...item, fileName: 'doc', fileUri: 'file:///cache/doc' },
      controller.signal
    )
  ).rejects.toMatchObject({ name: 'AbortError' });
  await transfer;
  expect(writes).toEqual(['empty']);
  expect(bytes.get((await storage.getItem(hash))!.fileUri!)).toBe('download');
});

test('首次复制失败后等待方重新复制，所有写入失败后清理可以回收目录', async () => {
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
  const retry = jest.fn(async () => {
    throw new Error('copy failed');
  });
  const waiting = expect(storage.addItemWithAttachment(item, retry)).rejects.toThrow('copy failed');
  jest.mocked(HISTORY_BASE_DIR.list).mockReturnValue([target]);
  expect(await storage.cleanupOrphanedData()).toBe(0);
  expect(retry).not.toHaveBeenCalled();
  fail(new Error('cancelled'));
  await expect(writing).rejects.toThrow('cancelled');
  await waiting;
  expect(retry).toHaveBeenCalledTimes(1);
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

test.each(['local', 'download'] as const)('附件入库仅复用当前记录登记的文件：%s', async (entry) => {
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
    expect(stored.fileUri).toBe(targetUri);
    expect((await storage.getItem(hash))?.fileUri).toBe(stored.fileUri);
    const copies = copy.mock.calls.length;
    const reused = await historyService.addLocalContent(content);
    expect(reused.fileUri).toBe(stored.fileUri);
    expect(copy).toHaveBeenCalledTimes(copies);
  } finally {
    raw.close();
  }
});

test.each([
  ['webdav', 'File', false],
  ['s3', 'Image', false],
  ['syncclipboard', 'File', false],
  ['syncclipboard', 'Image', true],
] as const)('%s 重下截断的 %s，历史同步=%s', async (server, type, enableHistorySync) => {
  const { raw, connection } = await createHistorySqlite();
  const storage = new HistoryStorage(
    new HistoryDatabase(
      async () => connection,
      async () => []
    )
  );
  jest.mocked(HISTORY_BASE_DIR.list).mockReturnValue([]);
  jest.spyOn(HistoryStorage, 'getInstance').mockReturnValue(storage);
  jest.spyOn(historyStorage, 'getItem').mockImplementation(storage.getItem.bind(storage));
  jest.spyOn(historyStorage, 'addItem').mockImplementation(storage.addItem.bind(storage));
  jest
    .spyOn(configService, 'getActiveServer')
    .mockResolvedValue({ type: server, url: 'https://example.org' });
  jest
    .spyOn(configService, 'getConfig')
    .mockResolvedValue({ ...DEFAULT_APP_CONFIG, enableHistorySync });
  const hash = 'a'.repeat(64);
  const name = type === 'File' ? 'data.pdf' : 'photo.png';
  const uri = HISTORY_BASE_DIR.uri + type + '-' + hash + '/' + name;
  const bytes = new Map([[uri, 'complete']]);
  mockAttachmentFiles(bytes);
  const content = {
    type,
    profileHash: hash,
    text: name,
    hasData: true,
    fileName: name,
    // 推送以 0 表示缺失时，仍应使用历史记录里的已知字节数。
    fileSize: server === 'webdav' ? 0 : 8,
  };
  const download = jest.fn(async (_name: string, dest: string) => {
    bytes.set(dest, 'complete');
    return dest;
  });
  const client = Object.assign(new SyncClipboardClient({ baseURL: 'https://example.org' }), {
    downloadFile: download,
    downloadData: download,
    subscribeRemoteHistoryChanged: () => () => {},
  });
  jest.mocked(getAPIClient).mockResolvedValue(client);
  const digest = jest.spyOn(hashUtils, 'calculateFileHash').mockResolvedValue('good');
  try {
    await storage.addItem(
      createHistoryItem({ ...content, dataName: name, timestamp: 1, fileUri: uri, size: 8 })
    );
    bytes.set(uri, 'cut');
    expect((await historyService.addRemoteContent(content)).fileUri).toBeUndefined();
    if (enableHistorySync) {
      await getHistorySyncService().ensureInitialized();
    } else {
      download.mockImplementationOnce(async (_, dest) => {
        bytes.set(dest, 'short');
        return dest;
      });
      await expect(downloadRemoteClipboard(content)).rejects.toThrow(/size mismatch/);
      expect(bytes).toEqual(new Map([[uri, 'cut']]));
      await expect(
        downloadRemoteClipboard({ ...content, transferDataHash: 'bad' })
      ).rejects.toThrow(/hash mismatch/);
      expect(bytes).toEqual(new Map([[uri, 'cut']]));
      download.mockClear();
      digest.mockClear();
    }
    const remote = { ...content, transferDataHash: 'good' };
    const result = await downloadRemoteClipboard(remote);
    expect(download.mock.calls.map(([id]) => id)).toEqual([
      enableHistorySync ? type + '-' + hash : name,
    ]);
    expect(result?.fileUri).toBe(uri);
    expect(bytes.get(uri)).toBe('complete');
    expect((await storage.getItem(hash))?.fileUri).toBe(uri);
    await downloadRemoteClipboard(remote);
    if (!enableHistorySync) {
      await downloadForStorage(remote);
    }
    expect(download).toHaveBeenCalledTimes(1);
    expect(digest).toHaveBeenCalledTimes(1);
  } finally {
    clipboardSyncState.setRemoteContent(null);
    await resetHistorySyncService();
    resetHistoryTransferQueue();
    raw.close();
  }
});

test.each(['Text', 'Group'] as const)('%s 的协议大小与附件字节数不同仍可复用', async (type) => {
  const fileUri = 'file:///history/attachment';
  mockAttachmentFiles(new Map([[fileUri, 'encoded bytes']]));
  const item = createHistoryItem({
    type,
    profileHash: 'a'.repeat(64),
    timestamp: 1,
    text: '',
    hasData: true,
    dataName: 'attachment',
    fileUri,
    size: 2,
  });
  jest.spyOn(historyService, 'getItem').mockResolvedValue(item);
  const download = jest.spyOn(configService, 'getActiveServer');
  try {
    const result = await downloadRemoteClipboard({
      ...item,
      fileUri: undefined,
      fileName: item.dataName,
      fileSize: item.size,
    });
    expect(result?.fileUri).toBe(fileUri);
    expect(download).not.toHaveBeenCalled();
  } finally {
    clipboardSyncState.setRemoteContent(null);
  }
});

test.each(['', 'complete'])('大小字段为 0 时兼容空文件和旧记录，内容为 "%s"', async (data) => {
  const bytes = new Map<string, string>();
  mockAttachmentFiles(bytes);
  const item = createHistoryItem({
    type: 'File',
    profileHash: 'a'.repeat(64),
    timestamp: 1,
    text: 'doc',
    hasData: true,
    dataName: 'doc',
    size: 0,
  });
  const downloadFile = jest.fn(async (_name: string, dest: string) => {
    bytes.set(dest, data);
    return dest;
  });
  jest
    .mocked(getAPIClient)
    .mockResolvedValue({ downloadFile } as unknown as Awaited<ReturnType<typeof getAPIClient>>);
  jest.spyOn(historyService, 'getItem').mockResolvedValue(item);
  jest.spyOn(historyService, 'addItem').mockImplementation(async (saved) => saved);
  const content = { ...item, fileName: item.dataName, fileSize: 0 };
  const result = await downloadForStorage(content);
  expect(bytes.get(result.fileUri!)).toBe(data);
  item.fileUri = result.fileUri;
  expect((await downloadForStorage(content)).fileUri).toBe(result.fileUri);
  expect(downloadFile).toHaveBeenCalledTimes(1);
});
