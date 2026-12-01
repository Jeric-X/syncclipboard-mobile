import { File } from 'expo-file-system';
import { nativeCalculateFileHash, nativeCopyFile, nativeZipFiles } from 'native-util';
import { historyStorage } from '@/storage/HistoryStorage';
import { historyService } from '@/services/history/HistoryService';
import { createHistoryItem } from '@/types/clipboard';
import {
  createContentFromFile,
  createContentFromMultipleFiles,
} from '@/utils/clipboard/clipboardContentUtils';
import { getHistoryFileUri } from '@/utils/fileStorage';

jest.mock('@/storage/HistoryStorage', () => ({
  historyStorage: { getItem: jest.fn(), addItem: jest.fn(), setOnChangeCallback: jest.fn() },
}));
jest.mock('@/utils/fileStorage', () => ({
  prepareTempFilePath: (name: string) => 'file:///temp/' + name,
  prepareHistoryFileUri: (_type: string, _hash: string, name: string) => 'file:///history/' + name,
  getHistoryFileUri: jest.fn(),
}));
jest.mock('@/utils/fileActions', () => ({}));
jest.mock('@/services/clipboard/LocalClipboard', () => ({}));
jest.mock('@/storage', () => jest.requireMock('@/storage/HistoryStorage'));
jest.mock('native-util', () => ({
  nativeCalculateFileHash: jest.fn(),
  nativeCopyFile: jest.fn(),
  nativeZipFiles: jest.fn(),
}));

const entries = [
  { uri: 'file:///input/a', fileName: 'a' },
  { uri: 'file:///input/b', fileName: 'b' },
];
const recordedUri = 'file:///history/old.zip';
beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(nativeCalculateFileHash).mockResolvedValue('ABC');
  jest.mocked(historyStorage.getItem).mockResolvedValue(null);
  jest.mocked(File).mockImplementation(
    (uri) =>
      ({
        uri,
        size: 12,
        info: () => ({ size: 12 }),
      }) as unknown as File
  );
});

it.each([
  ['Image', 'image/png'],
  ['File', 'application/octet-stream'],
] as const)('reuses a ready %s by the filename-dependent profile hash', async (type, mime) => {
  const build = (name: string) => createContentFromFile('file:///input/source', name, mime, 12);
  const original = await build('a.png');
  const item = createHistoryItem({
    type,
    text: 'a.png',
    dataName: 'a.png',
    fileUri: 'file:///history/a.png',
    hasData: true,
    profileHash: original.profileHash!,
    timestamp: 1,
  });
  jest
    .mocked(historyStorage.getItem)
    .mockImplementation(async (hash) => (hash === item.profileHash ? item : null));
  jest.mocked(getHistoryFileUri).mockResolvedValue(item.fileUri!);
  expect(await build('a.png')).toMatchObject({
    fileUri: item.fileUri,
    localClipboardHash: type === 'Image' ? 'ABC' : item.profileHash,
  });
  expect((await build('b.png')).profileHash).not.toBe(item.profileHash);
});

it('reuses the ready Group archive in any selection order and rebuilds a missing archive', async () => {
  const original = await createContentFromMultipleFiles(entries);
  const record = createHistoryItem({
    type: 'Group',
    text: 'a\nb',
    profileHash: original.profileHash!,
    dataName: 'old.zip',
    fileUri: recordedUri,
    hasData: true,
    timestamp: 1,
  });
  jest
    .mocked(historyStorage.getItem)
    .mockImplementation(async (hash) => (hash === record.profileHash ? record : null));
  jest.mocked(getHistoryFileUri).mockResolvedValue(recordedUri);
  jest.mocked(nativeZipFiles).mockClear();
  expect(await createContentFromMultipleFiles([...entries].reverse())).toMatchObject({
    fileName: 'old.zip',
    fileUri: recordedUri,
  });
  expect(nativeZipFiles).not.toHaveBeenCalled();
  jest.mocked(getHistoryFileUri).mockResolvedValue(null);
  const rebuilt = await createContentFromMultipleFiles(entries);
  expect(rebuilt.fileName).toBe('old.zip');
  expect(rebuilt.fileUri).not.toBe(recordedUri);
  expect(nativeZipFiles).toHaveBeenCalledTimes(1);
});

it('replaces a partial Group file before marking it ready', async () => {
  const source = await createContentFromMultipleFiles(entries);
  jest.mocked(historyStorage.getItem).mockResolvedValue(
    createHistoryItem({
      type: 'Group',
      text: 'a\nb',
      profileHash: source.profileHash!,
      dataName: 'old.zip',
      hasData: true,
      timestamp: 1,
    })
  );
  jest.mocked(getHistoryFileUri).mockResolvedValue(recordedUri);
  const rebuilt = await createContentFromMultipleFiles(entries);
  expect(rebuilt.fileUri).not.toBe(recordedUri);
  await historyService.addLocalContent(rebuilt);
  expect(nativeCopyFile).toHaveBeenCalledWith(rebuilt.fileUri, recordedUri);
  expect(historyStorage.addItem).toHaveBeenCalledWith(
    expect.objectContaining({ dataName: 'old.zip', fileUri: recordedUri })
  );
});

it('cancels a group lookup before returning an archive or compressing files', async () => {
  const controller = new AbortController();
  jest.mocked(historyStorage.getItem).mockImplementationOnce(async () => {
    controller.abort();
    return null;
  });
  await expect(
    createContentFromMultipleFiles(entries, { signal: controller.signal })
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(nativeZipFiles).not.toHaveBeenCalled();
});
