import { createTransferQueueChangedHandler } from '@/services/sync/historyTransferQueueChangedHandler';
import { clipboardSyncState } from '@/services/sync/SyncState';
import type { TransferTask } from '@/services/history/HistoryTransferQueue';
import { historyStorage } from '@/storage/HistoryStorage';
import { createHistoryItem, type ClipboardContent } from '@/types/clipboard';

jest.mock('@/stores/localClipboardStore', () => ({}));
jest.mock('@/utils/fileActions', () => ({ getExistingFile: (uri: string) => ({ uri }) }));

const handle = createTransferQueueChangedHandler();
const image = {
  type: 'Image',
  text: 'a.png',
  fileName: 'a.png',
  profileHash: 'AA',
  hasData: true,
} as const;
const fileUri = 'file:///history/a.png';
const task: TransferTask = {
  profileId: 'Image-AA',
  displayName: image.text,
  type: 'download',
  status: 'completed',
  progress: 100,
  bytesTransferred: 1024,
  createdTime: 1,
  failureCount: 0,
  abortController: new AbortController(),
  awaiter: Promise.resolve({ ...image, fileUri }),
};

beforeEach(() => {
  clipboardSyncState.setRemoteContent(image);
  clipboardSyncState.setDownloadingRemote(true);
  jest
    .spyOn(historyStorage, 'getItem')
    .mockResolvedValue(createHistoryItem({ ...image, timestamp: 1, fileUri }));
});

afterEach(() => {
  jest.restoreAllMocks();
  clipboardSyncState.setRemoteContent(null);
  clipboardSyncState.clearDownloadState();
});

it.each<[string, ClipboardContent | null]>([
  ['短文本', { type: 'Text', text: 'B', profileHash: 'BB', hasData: false }],
  ['同类型不同哈希', { ...image, profileHash: 'BB' }],
  ['同哈希不同类型', { ...image, type: 'File' }],
  ['卡片已清空', null],
])('读取历史期间切换卡片（%s），旧附件不再写入', async (_, next) => {
  const pending = handle(task);
  expect(historyStorage.getItem).toHaveBeenCalledWith(image.profileHash);
  clipboardSyncState.setRemoteContent(next);
  await pending;

  expect(clipboardSyncState.getState().remoteContent).toEqual(next);
});

it('读取历史期间同一附件的卡片刷新，保留新信息并补上路径', async () => {
  const pending = handle(task);
  const refreshed = { ...image, timestamp: 2 };
  clipboardSyncState.setRemoteContent(refreshed);
  await pending;

  expect(clipboardSyncState.getState().remoteContent).toEqual({ ...refreshed, fileUri });
  expect(clipboardSyncState.getState().downloadingRemote).toBe(false);
});

it('旧附件回调返回时保留新附件的下载进度', async () => {
  const pending = handle(task);
  clipboardSyncState.setRemoteContent({ ...image, profileHash: 'BB' });
  await handle({ ...task, profileId: 'Image-BB', status: 'running', progress: 25 });
  await pending;

  expect(clipboardSyncState.getState()).toMatchObject({
    downloadingRemote: true,
    downloadProgress: { progress: 0.25 },
  });
});
