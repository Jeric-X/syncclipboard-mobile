import {
  cancelRemoteClipboardDownload,
  downloadRemoteClipboard,
} from '@/services/sync/ClipboardSyncActions';
import { getClientService } from '@/services/client/ClientService';
import { historyService } from '@/services/history/HistoryService';
import { networkAutoSwitchService } from '@/services/NetworkAutoSwitchService';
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
  clipboardSyncState.beginDownload(task);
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

it.each([
  { scenario: '没有历史下载接手', takeOver: false, cancelFirst: true },
  { scenario: '取消后历史下载接手', takeOver: true, cancelFirst: true },
  { scenario: '历史下载接手后旧进度晚到', takeOver: true, cancelFirst: false },
])('旧剪贴板下载退出只清理自己的进度：$scenario', async ({ takeOver, cancelFirst }) => {
  jest.spyOn(historyService, 'getItem').mockResolvedValue(null);
  jest.spyOn(networkAutoSwitchService, 'ensureCurrentServer').mockResolvedValue(undefined);
  let finish!: (content: ClipboardContent) => void;
  const pending = new Promise<ClipboardContent>((resolve) => {
    finish = resolve;
  });
  const client = jest.spyOn(getClientService(), 'downloadData').mockReturnValueOnce(pending);
  const download = downloadRemoteClipboard(image);
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const [, externalProgressReporter, signal] = client.mock.calls[0];
    externalProgressReporter?.({ progress: 0.1, bytesTransferred: 10, totalBytes: 100 });
    expect(clipboardSyncState.getState().downloadProgress?.progress).toBe(0.1);
    if (cancelFirst) {
      await handle({ ...task, externalProgressReporter, status: 'running', progress: 10 });
      cancelRemoteClipboardDownload();
    }
    clipboardSyncState.setRemoteContent({ ...image, profileHash: 'BB' });
    if (takeOver) {
      await handle({ ...task, profileId: 'Image-BB', status: 'running', progress: 25 });
    }
    if (!cancelFirst) {
      externalProgressReporter?.({ progress: 0.6, bytesTransferred: 60, totalBytes: 100 });
      cancelRemoteClipboardDownload();
    }
    expect(signal?.aborted).toBe(true);
  } finally {
    finish({ ...image, fileUri });
    await download;
    // 取消时调用方可以提前返回，等底层下载的 finally 执行完。
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  expect(clipboardSyncState.getState()).toMatchObject({
    downloadingRemote: takeOver,
    downloadProgress: takeOver ? { progress: 0.25 } : null,
  });
});

it.each([false, true])(
  '剪贴板加入历史下载后没有新进度，任务结束仍能清理（此前已加入：%s）',
  async (joined) => {
    const active: TransferTask = {
      ...task,
      status: 'running',
      progress: 90,
      externalProgressReporter: joined ? jest.fn() : undefined,
    };
    await handle(active);
    const previous = active.externalProgressReporter;
    active.externalProgressReporter = jest.fn();
    if (previous) {
      clipboardSyncState.clearDownloadState(previous);
      expect(clipboardSyncState.getState().downloadingRemote).toBe(true);
    }
    active.status = 'completed';
    await handle(active);
    expect(clipboardSyncState.getState()).toMatchObject({
      downloadingRemote: false,
      downloadProgress: null,
    });
  }
);

it.each([false, true])(
  '卡片切换后历史下载结束只清理自己的进度（新任务接手：%s）',
  async (takeOver) => {
    const active: TransferTask = { ...task, status: 'running', progress: 90 };
    await handle(active);
    clipboardSyncState.setRemoteContent({ ...image, profileHash: 'BB' });
    if (takeOver) {
      await handle({ ...task, profileId: 'Image-BB', status: 'running', progress: 25 });
    }
    active.status = 'completed';
    await handle(active);
    expect(historyStorage.getItem).not.toHaveBeenCalled();
    expect(clipboardSyncState.getState()).toMatchObject({
      downloadingRemote: takeOver,
      downloadProgress: takeOver ? { progress: 0.25 } : null,
    });
  }
);

it('剪贴板下载结束等待时清理共用历史任务的进度', async () => {
  jest.spyOn(historyService, 'getItem').mockResolvedValue(null);
  jest.spyOn(networkAutoSwitchService, 'ensureCurrentServer').mockResolvedValue(undefined);
  jest.spyOn(getClientService(), 'downloadData').mockImplementationOnce(async (_, report) => {
    await handle({ ...task, status: 'waitForRetry', externalProgressReporter: report });
    throw new Error('download failed');
  });

  await expect(downloadRemoteClipboard(image)).rejects.toThrow('download failed');
  expect(clipboardSyncState.getState()).toMatchObject({
    downloadingRemote: false,
    downloadProgress: null,
  });
});
