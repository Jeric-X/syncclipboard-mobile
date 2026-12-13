import type { IHistoryAPI } from '@/api/history';
import { HistoryTransferQueue } from '@/services/history/HistoryTransferQueue';
import { createTransferQueueChangedHandler } from '@/services/sync/historyTransferQueueChangedHandler';
import { clipboardSyncState } from '@/services/sync/SyncState';
import { nativeZipFiles } from 'native-util';
import { createContentFromMultipleFiles } from '@/utils/clipboard/clipboardContentUtils';
import { clipboardContentToItem, contentToProfileDto } from '@/utils/clipboard/convert';

jest.mock('@/services/clipboard/LocalClipboard', () => ({}));
jest.mock('@/utils/fileActions', () => ({}));
jest.mock('@/stores/localClipboardStore', () => ({
  useLocalClipboardStore: { subscribe: jest.fn() },
}));
jest.mock('@/utils', () => ({ getProfileId: (type: string, hash: string) => type + '-' + hash }));
jest.mock('@/storage/HistoryStorage', () => ({
  HistoryStorage: { getInstance: () => mockStorage },
  historyStorage: { getItem: async () => null },
  recordedAttachmentUri: () => undefined,
}));
jest.mock('@/utils/fileStorage', () => ({
  prepareTempFilePath: () => 'file:///group.zip',
  getHistoryFileDir: () => ({ uri: 'file:///history', exists: true }),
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

const mockStorage = {
  getItem: jest.fn(),
  updateItem: jest.fn(),
};

it.each([
  [264, 264, 0.5],
  [-1, 0, -1],
])(
  'forwards Group downloads with ZIP length %i to the home card',
  async (length, totalBytes, progress) => {
    const group = {
      type: 'Group',
      text: '甲.txt\n乙.txt',
      profileHash: 'hash',
      fileName: 'group.zip',
      fileSize: 48,
      hasData: true,
    } as const;
    mockStorage.getItem.mockResolvedValue(clipboardContentToItem(group));
    const queue = new HistoryTransferQueue();
    queue.onTaskStatusChanged(createTransferQueueChangedHandler());
    const report = jest.fn();
    let homeProgress;
    const downloadData: IHistoryAPI['downloadData'] = async (_id, uri, _signal, notify) => {
      notify?.({ bytesTransferred: 132, totalBytes: length, progress: -1 });
      homeProgress = clipboardSyncState.getState().downloadProgress;
      return uri;
    };
    queue.setHistoryAPI({ downloadData } as IHistoryAPI);
    clipboardSyncState.setRemoteContent(group);
    try {
      await queue.enqueue('Group-hash', 'download', 'group.zip', { progress: report }).task.awaiter;
      const expected = { bytesTransferred: 132, totalBytes, progress };
      expect(report).toHaveBeenCalledWith(expected);
      expect(homeProgress).toEqual(expected);
    } finally {
      clipboardSyncState.setRemoteContent(null);
      clipboardSyncState.clearDownloadState();
    }
  }
);
