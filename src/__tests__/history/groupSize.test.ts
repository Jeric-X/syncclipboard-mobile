import type { IHistoryAPI } from '@/api/history';
import { HistoryTransferQueue } from '@/services/history/HistoryTransferQueue';
import { HistoryStorage } from '@/storage/HistoryStorage';
import { HistorySyncStatus, createHistoryItem } from '@/types/clipboard';
import { nativeZipFiles } from 'native-util';
import { createContentFromMultipleFiles } from '@/utils/clipboard/clipboardContentUtils';
import {
  clipboardContentToItem,
  contentToProfileDto,
  historyItemToDto,
} from '@/utils/clipboard/convert';

jest.mock('@/services/clipboard/LocalClipboard', () => ({}));
jest.mock('@/storage/HistoryDatabase', () => ({
  HistoryDatabase: jest.fn(() => ({ load: async () => [], save: jest.fn() })),
}));
jest.mock('@/storage/ConfigStorage', () => ({ configStorage: { getConfig: async () => ({}) } }));
jest.mock('@/utils/fileActions', () => ({ getExistingFile: (uri: string) => ({ uri }) }));
jest.mock('@/utils/fileStorage', () => ({
  HISTORY_BASE_DIR: { uri: 'file:///history', exists: false },
  getHistoryFileDir: () => ({ uri: 'file:///history', exists: true }),
  prepareTempFilePath: () => 'file:///group.zip',
}));
jest.mock('native-util', () => ({
  nativeCalculateFileHash: jest.fn().mockResolvedValue('file-hash'),
  nativeZipFiles: jest.fn(),
}));
jest.mock('expo-file-system', () => ({
  File: jest.fn((uri: string, name?: string) => ({
    uri: name ? 'file:///history/' + name : uri,
    info: () => ({ size: mockSizes.get(uri) }),
  })),
}));

const mockSizes = new Map<string, number>();
const files = ['甲.txt', '乙.txt'].map((fileName) => ({ fileName, uri: `file:///${fileName}` }));

it.each([
  [16, 32, 264],
  [4096, 2048, 320],
  [0, 0, 200],
])('Group uses original sizes %i + %i regardless of ZIP size %i', async (first, second, zip) => {
  mockSizes.set(files[0].uri, first);
  mockSizes.set(files[1].uri, second);
  mockSizes.set('file:///group.zip', zip);

  const forward = await createContentFromMultipleFiles(files);
  const reversed = [...files].reverse();
  const backward = await createContentFromMultipleFiles(reversed);

  expect(await contentToProfileDto(forward)).toMatchObject({ type: 'Group', size: first + second });
  expect(clipboardContentToItem(backward).size).toBe(first + second);
  expect(backward.profileHash).toBe(forward.profileHash);
  expect(backward.text).toBe(forward.text);
  expect(nativeZipFiles).toHaveBeenLastCalledWith(
    reversed.map((file) => file.uri),
    'file:///group.zip',
    undefined,
    undefined
  );
});

function groupItem(size: number) {
  return createHistoryItem({
    type: 'Group',
    text: '甲.txt\n乙.txt',
    profileHash: 'hash',
    dataName: 'group.zip',
    hasData: true,
    size,
    timestamp: 1,
  });
}

it.each([48, 0])(
  're-sharing a legacy Group updates its size to %i while reusing the ZIP',
  async (size) => {
    const storage = new HistoryStorage();
    const old = { ...groupItem(264), fileUri: 'file:///history/old.zip' };
    await storage.addItems([old]);
    const prepare = jest.fn();
    const saved = await storage.addItemWithAttachment(groupItem(size), prepare);
    expect(prepare).not.toHaveBeenCalled();
    expect(saved.fileUri).toBe(old.fileUri);
    expect(historyItemToDto(saved).size).toBe(size);
    await storage.addItem({ ...groupItem(264), syncStatus: HistorySyncStatus.Synced });
    expect((await storage.getItem(old.profileHash))?.size).toBe(size);
  }
);

it.each([
  [264, 264, 0.5],
  [-1, 0, -1],
])(
  'Group download reports ZIP response length %i independently of the original size',
  async (length, totalBytes, progress) => {
    const storage = new HistoryStorage();
    await storage.addItem(groupItem(48));
    const getStorage = jest.spyOn(HistoryStorage, 'getInstance').mockReturnValue(storage);
    const queue = new HistoryTransferQueue();
    getStorage.mockRestore();
    const downloadData: IHistoryAPI['downloadData'] = async (_id, uri, _signal, report) => {
      report?.({ bytesTransferred: 132, totalBytes: length, progress: -1 });
      return uri;
    };
    queue.setHistoryAPI({ downloadData } as IHistoryAPI);
    const report = jest.fn();
    await queue.enqueue('Group-hash', 'download', 'group.zip', { progress: report }).task.awaiter;
    expect(report).toHaveBeenCalledWith({ bytesTransferred: 132, totalBytes, progress });
  }
);
