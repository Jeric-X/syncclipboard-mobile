import { File } from 'expo-file-system';
import { nativeSetClipboardImageFromFile } from 'native-util';
import { LocalClipboard } from '@/services/clipboard/LocalClipboard';
import { HistoryDatabase } from '@/storage/HistoryDatabase';
import { HistoryStorage, historyStorage } from '@/storage/HistoryStorage';
import {
  calculateFileHash,
  calculateFileHashes,
  calculateTextHash,
  calculateTextHashAndSize,
} from '@/utils/hash';
import { getHistoryFileUri } from '@/utils/fileStorage';
import * as clipboardProxy from '@/utils/clipboardProxy';
import { clipboardContentToItem, historyItemToContent } from '@/utils/clipboard/convert';
import { createContentFromFile } from '@/utils/clipboard/clipboardContentUtils';
import type { ClipboardContent } from '@/types/clipboard';

jest.mock('@/utils/clipboardProxy', () => ({
  getStringAsync: jest.fn().mockResolvedValue('content://clipboard/photo.png'),
  hasStringAsync: jest.fn().mockResolvedValue(false),
  hasImageAsync: jest.fn().mockResolvedValue(true),
  saveImageToFileAsync: jest.fn(),
}));
jest.mock('@/utils/index', () => ({ isTextInvalid: (text?: string) => !text }));
jest.mock('@/storage/ConfigStorage', () => ({ configStorage: { getConfig: async () => ({}) } }));
jest.mock('@/storage/HistoryStorage', () => ({
  ...jest.requireActual('@/storage/HistoryStorage'),
  historyStorage: { getItem: jest.fn(), updateItem: jest.fn(), getItemByLocalHash: jest.fn() },
}));
jest.mock('@/utils/hash', () => ({
  calculateFileHash: jest.fn(),
  calculateTextHash: jest.fn(),
  calculateTextHashAndSize: jest.fn(),
  calculateFileHashes: jest.fn(),
}));
jest.mock('@/utils/fileStorage', () => ({
  CLIPBOARD_TEMP_DIR: { exists: true, uri: 'file:///temp/' },
  prepareTempFilePath: (name: string) => `file:///temp/${name}`,
  getHistoryFileUri: jest.fn(),
}));
jest.mock('native-util', () => ({
  nativeSetClipboardImageFromFile: jest.fn(),
  nativeCopyFile: jest.fn().mockResolvedValue(undefined),
}));

const content: ClipboardContent = {
  type: 'Image',
  text: 'photo.png',
  fileName: 'photo.png',
  fileUri: 'file:///history/photo.png',
  profileHash: 'original-profile',
  hasData: true,
};
const fileHash = 'A'.repeat(64);

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(calculateFileHash).mockResolvedValue(fileHash);
  jest.mocked(calculateFileHashes).mockResolvedValue({ fileHash, profileHash: 'original-profile' });
  jest.mocked(nativeSetClipboardImageFromFile).mockResolvedValue(true);
  jest.mocked(File).mockImplementation(
    (uri) =>
      ({
        uri,
        name: String(uri).split('/').pop(),
        exists: true,
        size: 12,
        delete: jest.fn(),
      }) as unknown as File
  );
});

test('history conversions preserve the image byte hash in both directions', () => {
  const item = clipboardContentToItem({ ...content, localClipboardHash: fileHash });
  expect(item.localClipboardHash).toBe(fileHash);
  expect(historyItemToContent(item).localClipboardHash).toBe(fileHash);
});

test.each([false, true])(
  'copy repairs an old image before readback (remote=%s)',
  async (remote) => {
    let item = clipboardContentToItem(content);
    jest.mocked(historyStorage.getItem).mockImplementation(async () => item);
    jest.mocked(historyStorage.updateItem).mockImplementation(async (_, updates) => {
      item = { ...item, ...updates };
    });
    jest
      .mocked(historyStorage.getItemByLocalHash)
      .mockImplementation(async (hash) => (item.localClipboardHash === hash ? item : null));
    jest.mocked(getHistoryFileUri).mockResolvedValue(content.fileUri!);
    jest.mocked(clipboardProxy.saveImageToFileAsync).mockResolvedValue({
      filePath: 'file:///temp/random.png',
      mimeType: 'image/png',
    });
    const clipboard = new LocalClipboard();
    let readback: ClipboardContent | null = null;
    const remoteCopied = jest.fn();
    clipboard.registerRemoteCopiedCallback(remoteCopied);
    clipboard.registerCopyLifecycleCallbacks({
      onBeforeCopy: jest.fn(),
      onAfterCopy: async () => {
        readback = await clipboard.getClipboardContent();
      },
    });

    await clipboard.setClipboardContent(content, remote);

    expect(historyStorage.updateItem).toHaveBeenCalledWith(content.profileHash, {
      localClipboardHash: fileHash,
    });
    expect(readback).toMatchObject({
      profileHash: content.profileHash,
      fileName: content.fileName,
      localClipboardHash: fileHash,
    });
    expect(clipboardProxy.getStringAsync).not.toHaveBeenCalled();
    expect(remoteCopied).toHaveBeenCalledTimes(remote ? 1 : 0);
  }
);

test('a URI copied as actual text is still read as text', async () => {
  jest.mocked(clipboardProxy.hasStringAsync).mockResolvedValueOnce(true);
  jest.mocked(historyStorage.getItemByLocalHash).mockResolvedValue(null);
  jest.mocked(calculateTextHashAndSize).mockResolvedValue({ hash: 'text-profile', byteLength: 29 });

  await expect(new LocalClipboard().getClipboardContent()).resolves.toMatchObject({
    type: 'Text',
    text: 'content://clipboard/photo.png',
    profileHash: 'text-profile',
  });
  expect(clipboardProxy.hasImageAsync).not.toHaveBeenCalled();
});

test('a failed image write restores monitoring and does not mark a remote copy', async () => {
  jest
    .mocked(historyStorage.getItem)
    .mockResolvedValue(clipboardContentToItem({ ...content, localClipboardHash: fileHash }));
  jest.mocked(nativeSetClipboardImageFromFile).mockResolvedValue(false);
  const clipboard = new LocalClipboard();
  const afterCopy = jest.fn();
  const remoteCopied = jest.fn();
  clipboard.registerCopyLifecycleCallbacks({ onBeforeCopy: jest.fn(), onAfterCopy: afterCopy });
  clipboard.registerRemoteCopiedCallback(remoteCopied);
  await expect(clipboard.setClipboardContent(content, true)).rejects.toThrow('Failed to set image');
  expect(afterCopy).toHaveBeenCalledTimes(1);
  expect(remoteCopied).not.toHaveBeenCalled();
  expect(historyStorage.updateItem).not.toHaveBeenCalled();
});

test('importing an image retains a byte hash instead of its filename-dependent profile hash', async () => {
  const imported = await createContentFromFile(
    'file:///picked/photo.png',
    'photo.png',
    'image/png',
    12
  );
  expect(imported.profileHash).toBe('original-profile');
  expect(clipboardContentToItem(imported).localClipboardHash).toBe(fileHash);
});

test('readback preserves the selected record when another image has identical bytes', async () => {
  const selected = clipboardContentToItem({ ...content, localClipboardHash: fileHash });
  const other = { ...selected, profileHash: 'other-profile', dataName: 'other.png' };
  jest.mocked(historyStorage.getItem).mockResolvedValue(selected);
  jest.mocked(historyStorage.getItemByLocalHash).mockResolvedValue(other);
  jest.mocked(getHistoryFileUri).mockResolvedValue(content.fileUri!);
  jest
    .mocked(clipboardProxy.saveImageToFileAsync)
    .mockResolvedValue({ filePath: 'file:///temp/random.png', mimeType: 'image/png' });
  const clipboard = new LocalClipboard();
  await clipboard.setClipboardContent(content, true);
  await expect(clipboard.getClipboardContent()).resolves.toMatchObject({
    profileHash: content.profileHash,
    fileName: content.fileName,
  });
});

test('a different system image is not mistaken for the last copied record', async () => {
  jest
    .mocked(historyStorage.getItem)
    .mockResolvedValue(clipboardContentToItem({ ...content, localClipboardHash: fileHash }));
  jest.mocked(historyStorage.getItemByLocalHash).mockResolvedValue(null);
  const clipboard = new LocalClipboard();
  await clipboard.setClipboardContent(content, true);
  jest.mocked(calculateFileHash).mockResolvedValue('B'.repeat(64));
  jest.mocked(calculateTextHash).mockResolvedValue('new-profile');
  jest
    .mocked(clipboardProxy.saveImageToFileAsync)
    .mockResolvedValue({ filePath: 'file:///temp/random.png', mimeType: 'image/png' });
  await expect(clipboard.getClipboardContent()).resolves.toMatchObject({
    profileHash: 'new-profile',
    localClipboardHash: 'B'.repeat(64),
  });
});

test.each([
  ['image/webp', undefined, 'webp', 'File'],
  ['image/heic', undefined, 'heic', 'File'],
  ['image/heif', undefined, 'heif', 'File'],
  ['image/tiff', undefined, 'tiff', 'File'],
  ['image/avif', undefined, 'avif', 'File'],
  ['image/tiff', 'tiff', 'tiff', 'File'],
  ['image/png', undefined, 'png', 'Image'],
  ['image/apng', undefined, 'png', 'Image'],
  ['image/X-PNG', undefined, 'png', 'Image'],
  ['image/x-jpg', undefined, 'jpg', 'Image'],
  ['image/pjpeg', undefined, 'jpg', 'Image'],
  ['image/jpeg', undefined, 'jpg', 'Image'],
  ['image/gif', undefined, 'gif', 'Image'],
  ['image/bmp', 'bmp', 'bmp', 'Image'],
  ['image/vnd.wap.wbmp', undefined, 'bin', 'File'],
  ['image/x-ms-bmp', undefined, 'bmp', 'Image'],
] as const)(
  'classifies clipboard %s using the file import rule',
  async (mimeType, fileExtension, ext, type) => {
    jest.mocked(historyStorage.getItemByLocalHash).mockResolvedValue(null);
    jest.mocked(clipboardProxy.saveImageToFileAsync).mockResolvedValue({
      filePath: 'file:///temp/source.' + ext,
      mimeType,
      fileExtension,
    });
    const fileName = fileHash.slice(0, 16) + '.' + ext;
    const shared = await createContentFromFile('file:///picked/' + fileName, fileName, mimeType);
    expect(shared.type).toBe(type);
    await expect(new LocalClipboard().getClipboardContent()).resolves.toMatchObject({
      type: shared.type,
      fileName,
      localClipboardHash: fileHash,
    });
  }
);

test('finds the local SVG among text and unavailable files with matching bytes', async () => {
  const text = clipboardContentToItem({
    type: 'Text',
    text: '<svg/>',
    profileHash: fileHash,
    localClipboardHash: fileHash,
    hasData: false,
    timestamp: 3,
  });
  const svg = clipboardContentToItem({
    type: 'File',
    text: 'icon.svg',
    fileName: 'icon.svg',
    fileUri: 'file:///history/icon.svg',
    profileHash: 'svg-profile',
    localClipboardHash: fileHash,
    hasData: true,
    timestamp: 1,
  });
  const missing = {
    ...svg,
    dataName: 'other.svg',
    profileHash: 'missing-profile',
    fileUri: undefined,
    timestamp: 2,
  };
  const database = new HistoryDatabase();
  jest.spyOn(database, 'load').mockResolvedValue([text, missing, svg]);
  const storage = new HistoryStorage(database);
  jest.spyOn(storage, 'cleanupOrphanedData').mockResolvedValue(0);
  jest
    .mocked(historyStorage.getItemByLocalHash)
    .mockImplementation(storage.getItemByLocalHash.bind(storage));
  expect(await storage.getItemByLocalHash(fileHash)).toMatchObject({
    type: 'File',
  });
  jest.mocked(clipboardProxy.saveImageToFileAsync).mockResolvedValue({
    filePath: 'file:///temp/source.svg',
    mimeType: 'image/svg+xml',
  });
  await expect(new LocalClipboard().getClipboardContent()).resolves.toMatchObject({
    type: 'File',
    fileName: 'icon.svg',
    profileHash: svg.profileHash,
  });
});

test('a WebP file import can be found when its bytes are later read from the clipboard', async () => {
  const imported = await createContentFromFile(
    'file:///picked/original.webp',
    'original.webp',
    'image/webp'
  );
  const cached = clipboardContentToItem(imported);
  jest
    .mocked(historyStorage.getItemByLocalHash)
    .mockImplementation(async (hash) => (hash === cached.localClipboardHash ? cached : null));
  jest.mocked(clipboardProxy.saveImageToFileAsync).mockResolvedValue({
    filePath: 'file:///temp/source.webp',
    mimeType: 'image/webp',
  });
  await expect(new LocalClipboard().getClipboardContent()).resolves.toMatchObject({
    type: 'File',
    fileName: 'original.webp',
    profileHash: imported.profileHash,
  });
});

test('repeated clipboard images leave one readable cached file', async () => {
  const source = 'file:///temp/random.png';
  const files = new Set<string>();
  jest.mocked(historyStorage.getItemByLocalHash).mockResolvedValue(null);
  jest.mocked(clipboardProxy.saveImageToFileAsync).mockImplementation(async () => {
    files.add(source);
    return { filePath: source, mimeType: 'image/png' };
  });
  jest.mocked(File).mockImplementation((path) => {
    const uri = String(path);
    return {
      uri,
      exists: files.has(uri),
      size: files.has(uri) ? 12 : 0,
      delete: () => files.delete(uri),
      async move(target: File) {
        await new Promise(setImmediate);
        if (files.has(target.uri)) {
          throw new Error('Target already exists');
        }
        files.delete(uri);
        files.add(target.uri);
      },
    } as unknown as File;
  });
  const clipboard = new LocalClipboard();
  const first = await clipboard.getClipboardContent();
  const fileUri = 'file:///temp/' + fileHash.slice(0, 16) + '.png';
  expect(first).toMatchObject({ fileUri, fileSize: 12 });
  await expect(clipboard.getClipboardContent()).resolves.toMatchObject({ fileUri });
  expect([...files]).toEqual([fileUri]);
});

test('keeps the inferred HEIC filename if moving the native temporary file fails', async () => {
  const source = 'file:///temp/native.png';
  const name = fileHash.slice(0, 16) + '.heic';
  jest.mocked(File).mockImplementation(
    (uri) =>
      ({
        uri,
        exists: uri === source,
        name: String(uri).split('/').pop(),
        size: 12,
        move: async () => {
          throw new Error('move failed');
        },
      }) as unknown as File
  );
  jest.mocked(historyStorage.getItemByLocalHash).mockResolvedValue(null);
  jest
    .mocked(clipboardProxy.saveImageToFileAsync)
    .mockResolvedValue({ filePath: source, mimeType: 'image/heic' });
  await expect(new LocalClipboard().getClipboardContent()).resolves.toMatchObject({
    type: 'File',
    fileName: name,
    text: name,
    fileUri: source,
  });
  expect(calculateTextHash).toHaveBeenCalledWith(name + '|' + fileHash);
});

test.each([undefined, '', 'file:///deleted.png'])(
  'rejects image copy without an accessible local file (%s) and resumes monitoring',
  async (fileUri) => {
    jest.mocked(File).mockImplementation(() => ({ exists: false }) as File);
    const clipboard = new LocalClipboard();
    const afterCopy = jest.fn();
    const remoteCopied = jest.fn();
    clipboard.registerCopyLifecycleCallbacks({ onBeforeCopy: jest.fn(), onAfterCopy: afterCopy });
    clipboard.registerRemoteCopiedCallback(remoteCopied);

    await expect(clipboard.setClipboardContent({ ...content, fileUri }, true)).rejects.toThrow(
      'Local file not found'
    );
    expect(calculateFileHash).not.toHaveBeenCalled();
    expect(nativeSetClipboardImageFromFile).not.toHaveBeenCalled();
    expect(historyStorage.updateItem).not.toHaveBeenCalled();
    expect(afterCopy).toHaveBeenCalledWith(undefined);
    expect(remoteCopied).not.toHaveBeenCalled();
  }
);
