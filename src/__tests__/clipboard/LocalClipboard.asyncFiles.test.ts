import { File } from 'expo-file-system';
import { nativeCalculateFileHash } from 'native-util';
import { LocalClipboard } from '@/services/clipboard/LocalClipboard';
import { historyStorage } from '@/storage/HistoryStorage';

jest.mock('@/utils/index', () => ({ isTextInvalid: (text: string) => !text }));
jest.mock('@/utils/clipboardProxy', () => ({
  hasStringAsync: async () => false,
  hasImageAsync: async () => true,
  saveImageToFileAsync: async () => ({ filePath: 'file:///random.png', mimeType: 'image/png' }),
}));
jest.mock('@/storage/HistoryStorage', () => ({
  recordedAttachmentUri: () => undefined,
  historyStorage: { getItem: async () => null, getItemByLocalHash: jest.fn() },
}));
jest.mock('@/utils/fileStorage', () => ({
  getLongTextCacheDirectory: () => ({ uri: 'file:///long_text' }),
  CLIPBOARD_TEMP_DIR: { exists: true, uri: 'file:///temp' },
  prepareTempFilePath: (name: string) => 'file:///temp/' + name,
}));

const text = '中文😀'.repeat(300);
const source = 'file:///random.png';
const hash = 'A'.repeat(64);
const target = 'file:///temp/' + hash.slice(0, 16) + '.png';

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(nativeCalculateFileHash).mockResolvedValue(hash);
  jest.mocked(historyStorage.getItemByLocalHash).mockResolvedValue(null);
});

test('长文本写完后才校验 UTF-8 字节数并返回附件', async () => {
  const file = {
    uri: 'file:///long_text/cache.txt',
    exists: false,
    size: 0,
    async write(bytes: Uint8Array) {
      await Promise.resolve();
      this.size = bytes.length;
    },
  };
  jest.mocked(File).mockReturnValue(file as unknown as File);
  const content = await new LocalClipboard().getTextContentFromString(text);
  expect(content).toMatchObject({ hasData: true, fileUri: file.uri, fileSize: text.length });
  expect(file.size).toBe(Buffer.byteLength(text));
});

test('图片移动完成后才查询历史，重复读取复用哈希文件并删除新的临时文件', async () => {
  const pending = Promise.withResolvers<void>();
  let moved = false;
  const move = jest.fn(async () => {
    await pending.promise;
    moved = true;
  });
  const remove = jest.fn();
  jest.mocked(File).mockImplementation((uri) => {
    if (uri === source) {
      return { uri, move, delete: remove } as unknown as File;
    }
    return { uri, exists: moved, size: moved ? 12 : 0 } as File;
  });
  const clipboard = new LocalClipboard();
  const first = clipboard.getClipboardContent();
  await new Promise(setImmediate);
  expect(move).toHaveBeenCalledWith(expect.objectContaining({ uri: target }));
  expect(historyStorage.getItemByLocalHash).not.toHaveBeenCalled();
  pending.resolve();
  await expect(first).resolves.toMatchObject({ fileUri: target, fileSize: 12 });
  await expect(clipboard.getClipboardContent()).resolves.toMatchObject({ fileUri: target });
  expect(move).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenCalledTimes(1);
});

test('长文本异步写入失败时保留完整内联文本', async () => {
  const write = jest.fn().mockRejectedValue(new Error('write failed'));
  jest.mocked(File).mockReturnValue({ exists: false, write } as unknown as File);
  const content = await new LocalClipboard().getTextContentFromString(text);
  expect(write).toHaveBeenCalledTimes(1);
  expect(content).toMatchObject({ text, hasData: false });
  expect(content.fileUri).toBeUndefined();
});

test('图片重命名异步失败后从原路径读取，保留哈希文件名', async () => {
  const move = jest.fn().mockRejectedValue(new Error('move failed'));
  jest
    .mocked(File)
    .mockImplementation(
      (uri) =>
        ({ uri, exists: uri === source, size: uri === source ? 12 : 0, move }) as unknown as File
    );
  await expect(new LocalClipboard().getClipboardContent()).resolves.toMatchObject({
    fileUri: source,
    fileName: hash.slice(0, 16) + '.png',
    fileSize: 12,
  });
  expect(move).toHaveBeenCalledTimes(1);
});
