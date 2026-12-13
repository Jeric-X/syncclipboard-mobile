import {
  cancelRemoteClipboardDownload,
  downloadRemoteClipboard,
} from '@/services/sync/ClipboardSyncActions';
import { getClientService } from '@/services/client/ClientService';
import { historyService } from '@/services/history/HistoryService';
import { networkAutoSwitchService } from '@/services/NetworkAutoSwitchService';
import { createTransferQueueChangedHandler } from '@/services/sync/historyTransferQueueChangedHandler';
import { clipboardSyncState } from '@/services/sync/SyncState';
import { type TransferTask, type ProgressCallback } from '@/services/history/HistoryTransferQueue';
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

it.each<[string, ClipboardContent | null]>([
  ['换哈希', { ...image, profileHash: 'BB' }],
  ['换类型', { ...image, type: 'File' }],
  ['清空', null],
])('卡片%s立即清理进度，旧下载不能重新显示', async (_, next) => {
  await handle({ ...task, status: 'running', progress: 90 });
  clipboardSyncState.setRemoteContent(next);
  expect(clipboardSyncState.getState()).toMatchObject({
    downloadingRemote: false,
    downloadProgress: null,
  });

  clipboardSyncState.beginDownload(image);
  clipboardSyncState.setDownloadProgress(image, {
    progress: 0.9,
    bytesTransferred: 9,
    totalBytes: 10,
  });
  expect(clipboardSyncState.getState()).toMatchObject({
    downloadingRemote: false,
    downloadProgress: null,
  });
});

it('刷新同一附件保留进度，只有匹配的类型和哈希能清理', async () => {
  clipboardSyncState.beginDownload(image);
  clipboardSyncState.setDownloadProgress(image, {
    progress: 0.25,
    bytesTransferred: 1,
    totalBytes: 4,
  });
  clipboardSyncState.setRemoteContent({ ...image, timestamp: 2 });
  clipboardSyncState.clearDownloadState({ ...image, type: 'File' });
  expect(clipboardSyncState.getState().downloadProgress?.progress).toBe(0.25);
  clipboardSyncState.clearDownloadState({ ...image });
  expect(clipboardSyncState.getState().downloadingRemote).toBe(false);
});

it('无哈希附件切换文件名后，旧下载不影响新进度', () => {
  const a = { ...image, profileHash: undefined };
  const b = { ...a, fileName: 'b.png' };
  clipboardSyncState.setRemoteContent(a);
  clipboardSyncState.beginDownload(a);
  clipboardSyncState.setRemoteContent(b);
  clipboardSyncState.beginDownload(b);
  clipboardSyncState.setDownloadProgress(b, { progress: 0.25, bytesTransferred: 1, totalBytes: 4 });
  clipboardSyncState.clearDownloadState(a);
  expect(clipboardSyncState.getState().downloadProgress?.progress).toBe(0.25);
});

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
  let lateProgress: ProgressCallback | undefined;
  jest.spyOn(getClientService(), 'downloadData').mockImplementationOnce(async (_, report) => {
    lateProgress = report;
    // 手动下载入队时，队列先取消此前安排的重试。
    await handle({ ...task, status: 'cancelled', externalProgressReporter: jest.fn() });
    await handle({ ...task, status: 'waitForRetry', externalProgressReporter: report });
    throw new Error('download failed');
  });

  await expect(downloadRemoteClipboard(image)).rejects.toThrow('download failed');
  lateProgress?.({ progress: 0.8, bytesTransferred: 8, totalBytes: 10 });
  expect(clipboardSyncState.getState()).toMatchObject({
    downloadingRemote: false,
    downloadProgress: null,
  });
});

it('快捷下载开始后卡片才切换到该附件，下一次上报即可显示进度', () => {
  const next = { ...image, profileHash: 'BB' };
  clipboardSyncState.beginDownload(next);
  clipboardSyncState.setRemoteContent(next);
  clipboardSyncState.setDownloadProgress(next, {
    progress: 0.25,
    bytesTransferred: 1,
    totalBytes: 4,
  });
  expect(clipboardSyncState.getState()).toMatchObject({
    downloadingRemote: true,
    downloadProgress: { progress: 0.25 },
  });
});

it.each([true, false])(
  '历史页取消后重下同一附件，旧下载退出不清理新进度（取消时已切卡：%s）',
  async (switched) => {
    jest.spyOn(historyService, 'getItem').mockResolvedValue(null);
    jest.spyOn(networkAutoSwitchService, 'ensureCurrentServer').mockResolvedValue(undefined);
    jest.spyOn(getClientService(), 'downloadData').mockImplementationOnce(async (_, report) => {
      const oldTask = { ...task, externalProgressReporter: report };
      await handle({ ...oldTask, status: 'running', progress: 10 });
      if (switched) {
        clipboardSyncState.setRemoteContent({ ...image, profileHash: 'BB' });
      }
      const cancelled: TransferTask = { ...oldTask, status: 'cancelled' };
      await handle(cancelled);
      if (!switched) {
        expect(clipboardSyncState.getState().downloadProgress).toBeNull();
      }
      clipboardSyncState.setRemoteContent(image);
      await handle({ ...task, status: 'running', progress: 25 });
      // 底层传输在取消后仍可能发出一次进度通知。
      await handle(cancelled);
      report?.({ progress: 0.8, bytesTransferred: 8, totalBytes: 10 });
      throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
    });
    await expect(downloadRemoteClipboard(image)).resolves.toBeNull();
    expect(clipboardSyncState.getState()).toMatchObject({
      downloadingRemote: true,
      downloadProgress: { progress: 0.25 },
    });
  }
);

it.each(['running', 'pending', 'waitForRetry'] as const)(
  '选服时历史页独立下载同一附件，取消剪贴板请求保留历史状态（%s）',
  async (status) => {
    jest.spyOn(historyService, 'getItem').mockResolvedValue(null);
    const active: TransferTask = { ...task, status, progress: 25 };
    jest.spyOn(networkAutoSwitchService, 'ensureCurrentServer').mockImplementationOnce(async () => {
      await handle(active);
      cancelRemoteClipboardDownload();
    });
    await downloadRemoteClipboard(image);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(clipboardSyncState.getState()).toMatchObject({
      downloadingRemote: true,
      downloadProgress: status === 'running' ? { progress: 0.25 } : null,
    });
  }
);

it('服务停止后旧下载上报不能恢复卡片进度', () => {
  clipboardSyncState.beginDownload(image);
  clipboardSyncState.clearDownloadState();
  clipboardSyncState.setDownloadProgress(image, {
    progress: 0.8,
    bytesTransferred: 8,
    totalBytes: 10,
  });
  expect(clipboardSyncState.getState()).toMatchObject({
    downloadingRemote: false,
    downloadProgress: null,
  });
});

it('卡片切走又切回，立即恢复仍在下载的历史附件进度', async () => {
  await handle({ ...task, status: 'running', progress: 25 });
  clipboardSyncState.setRemoteContent({ ...image, profileHash: 'BB' });
  clipboardSyncState.setRemoteContent(image);
  expect(clipboardSyncState.getState().downloadProgress?.progress).toBe(0.25);
});

it('剪贴板已停止等待时，独立历史任务仍能显示排队状态', async () => {
  await handle({ ...task, status: 'waitForRetry', externalProgressReporter: jest.fn() });
  expect(clipboardSyncState.getState().downloadingRemote).toBe(true);
});
