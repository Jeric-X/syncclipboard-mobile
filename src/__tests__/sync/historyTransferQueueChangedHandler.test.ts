import {
  cancelClipboardTransfer,
  uploadLocalClipboard,
  downloadRemoteClipboard,
} from '@/services/sync/ClipboardSyncActions';
import { getClientService } from '@/services/client/ClientService';
import { historyService } from '@/services/history/HistoryService';
import { networkAutoSwitchService } from '@/services/NetworkAutoSwitchService';
import {
  handleDownloadTask,
  handleUploadTask,
} from '@/services/sync/historyTransferQueueChangedHandler';
import { clipboardSyncState } from '@/services/sync/SyncState';
import type { IHistoryAPI } from '@/api/history';
import { getClipboardSyncService } from '@/services/sync/ClipboardSyncService';
import { configService } from '@/services/ConfigService';
import { DEFAULT_APP_CONFIG } from '@/types/storage';
import {
  getHistoryTransferQueue,
  type TransferTask,
} from '@/services/history/HistoryTransferQueue';
import { historyStorage } from '@/storage/HistoryStorage';
import { createHistoryItem, type ClipboardContent } from '@/types/clipboard';
import { useLocalClipboardStore } from '@/stores/localClipboardStore';

jest.mock('@/utils/fileActions', () => ({ getExistingFile: (uri: string) => ({ uri }) }));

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
  clipboardSyncState.setDownloadProgress(image, null);
  jest
    .spyOn(historyStorage, 'getItem')
    .mockResolvedValue(createHistoryItem({ ...image, timestamp: 1, fileUri }));
});

afterEach(() => {
  jest.restoreAllMocks();
  clipboardSyncState.clearUploadState();
  useLocalClipboardStore.setState({ currentContent: null });
  clipboardSyncState.setRemoteContent(null);
  clipboardSyncState.clearDownloadState();
});

it.each<[string, ClipboardContent | null]>([
  ['短文本', { type: 'Text', text: 'B', profileHash: 'BB', hasData: false }],
  ['同类型不同哈希', { ...image, profileHash: 'BB' }],
  ['同哈希不同类型', { ...image, type: 'File' }],
  ['卡片已清空', null],
])('读取历史期间切换卡片（%s），旧附件不再写入', async (_, next) => {
  const pending = handleDownloadTask(task);
  expect(historyStorage.getItem).toHaveBeenCalledWith(image.profileHash);
  clipboardSyncState.setRemoteContent(next);
  await pending;

  expect(clipboardSyncState.getState().remoteContent).toEqual(next);
});

it('读取历史期间同一附件的卡片刷新，保留新信息并补上路径', async () => {
  const pending = handleDownloadTask(task);
  const refreshed = { ...image, timestamp: 2 };
  clipboardSyncState.setRemoteContent(refreshed);
  await pending;

  expect(clipboardSyncState.getState().remoteContent).toEqual({ ...refreshed, fileUri });
  expect(clipboardSyncState.getState().downloadingRemote).toBe(false);
});

it('旧附件回调返回时保留新附件的下载进度', async () => {
  const pending = handleDownloadTask(task);
  clipboardSyncState.setRemoteContent({ ...image, profileHash: 'BB' });
  await handleDownloadTask({ ...task, profileId: 'Image-BB', status: 'running', progress: 25 });
  await pending;

  expect(clipboardSyncState.getState()).toMatchObject({
    downloadingRemote: true,
    downloadProgress: { progress: 0.25 },
  });
});

it.each([true, false])('A 取消后迟退，只清理自己的下载进度（B 接手：%s）', async (takeOver) => {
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
    const [, report, signal] = client.mock.calls[0];
    report?.({ progress: 0.1, bytesTransferred: 10, totalBytes: 100 });
    expect(clipboardSyncState.getState().downloadProgress?.progress).toBe(0.1);
    cancelClipboardTransfer('download', image);
    expect(signal?.aborted).toBe(true);
    if (takeOver) {
      clipboardSyncState.setRemoteContent({ ...image, profileHash: 'BB' });
      await handleDownloadTask({ ...task, profileId: 'Image-BB', status: 'running', progress: 25 });
    }
  } finally {
    finish(image);
    await download;
  }
  // 取消会提前结束等待，等底层下载的 finally 执行完再检查卡片。
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(clipboardSyncState.getState()).toMatchObject({
    downloadingRemote: takeOver,
    downloadProgress: takeOver ? { progress: 0.25 } : null,
  });
});

it('切换附件即清空旧进度，A 的迟到上报不会覆盖 B', async () => {
  const progress = { progress: 0.1, bytesTransferred: 1, totalBytes: 10 };
  clipboardSyncState.setDownloadProgress(image, progress);
  clipboardSyncState.setRemoteContent({ ...image, type: 'File' });
  expect(clipboardSyncState.getState().downloadProgress).toBeNull();
  await handleDownloadTask({ ...task, profileId: 'File-AA', status: 'running', progress: 25 });
  clipboardSyncState.setDownloadProgress(image, progress);
  clipboardSyncState.clearDownloadState(image);
  expect(clipboardSyncState.getState().downloadProgress?.progress).toBe(0.25);
});

it.each([true, false])('上传 A 取消后迟退，只清理自己的进度（B 接手：%s）', async (takeOver) => {
  const { setCurrentContentDisplay } = useLocalClipboardStore.getState();
  setCurrentContentDisplay(image);
  jest.spyOn(networkAutoSwitchService, 'ensureCurrentServer').mockResolvedValue(undefined);
  const upload = uploadLocalClipboard(image);
  expect(clipboardSyncState.getState().uploadingClipboard).toBe(true);
  cancelClipboardTransfer('upload', image);
  if (takeOver) {
    setCurrentContentDisplay({ ...image, profileHash: 'BB' });
    handleUploadTask({
      ...task,
      type: 'upload',
      profileId: 'Image-BB',
      status: 'running',
      progress: 25,
    });
  }
  await expect(upload).rejects.toMatchObject({ name: 'AbortError' });
  expect(clipboardSyncState.getState()).toMatchObject({
    uploadingClipboard: takeOver,
    uploadProgress: takeOver ? { progress: 0.25 } : null,
  });
});

it('本地卡片换类型时清空旧进度，A 的迟到上报不会覆盖 B', async () => {
  const { setCurrentContentDisplay } = useLocalClipboardStore.getState();
  setCurrentContentDisplay(image);
  const progress = { progress: 0.1, bytesTransferred: 1, totalBytes: 10 };
  clipboardSyncState.setUploadProgress(image, progress);
  setCurrentContentDisplay({ ...image, timestamp: 2 });
  expect(clipboardSyncState.getState().uploadProgress).toEqual(progress);

  setCurrentContentDisplay({ ...image, type: 'File' });
  expect(clipboardSyncState.getState()).toMatchObject({
    uploadingClipboard: false,
    uploadProgress: null,
  });
  handleUploadTask({
    ...task,
    type: 'upload',
    profileId: 'File-AA',
    status: 'running',
    progress: 25,
  });
  clipboardSyncState.setUploadProgress(image, progress);
  expect(clipboardSyncState.getState().uploadProgress?.progress).toBe(0.25);
});

describe('自动同步暂停期间的历史上传', () => {
  const service = getClipboardSyncService();
  const queue = getHistoryTransferQueue();
  let notify: Parameters<IHistoryAPI['uploadRecord']>[3];
  let finish: () => void;
  let upload: Promise<ClipboardContent>;

  beforeEach(async () => {
    jest.spyOn(configService, 'getConfig').mockResolvedValue(DEFAULT_APP_CONFIG);
    jest.spyOn(historyStorage, 'updateSyncStatus').mockResolvedValue(undefined);
    useLocalClipboardStore.getState().setCurrentContentDisplay(image);
    await service.start();
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const uploadRecord: IHistoryAPI['uploadRecord'] = async (record, _uri, _signal, progress) => {
      notify = progress;
      await pending;
      return record;
    };
    queue.setHistoryAPI({
      getRecord: jest.fn().mockResolvedValue({ isDeleted: true }),
      uploadRecord,
    } as unknown as IHistoryAPI);
    upload = queue.enqueue(task.profileId, 'upload', image.text, {}).task.awaiter;
    await new Promise<void>((resolve) => setImmediate(resolve));
    report(25);
    expect(clipboardSyncState.getState().uploadProgress?.progress).toBe(0.25);
    await service.stop();
  });

  function report(percent: number) {
    notify?.({ progress: percent / 100, bytesTransferred: percent, totalBytes: 100 });
  }

  afterEach(async () => {
    finish();
    await upload;
    notify = undefined;
    await service.stop();
    queue.setHistoryAPI(null);
  });

  it('后台完成后，回到前台没有残留的上传进度', async () => {
    finish();
    await upload;
    await service.start();
    expect(clipboardSyncState.getState()).toMatchObject({
      uploadingClipboard: false,
      uploadProgress: null,
    });
  });

  it('后台继续上传时，回到前台保留最新进度', async () => {
    report(50);
    expect(service.isStarted()).toBe(false);
    await service.start();
    expect(clipboardSyncState.getState()).toMatchObject({
      uploadingClipboard: true,
      uploadProgress: { progress: 0.5 },
    });
  });

  it('反复暂停和恢复后，每次上传进度只更新一次', async () => {
    await service.start();
    await service.stop();
    await service.start();
    const update = jest.spyOn(clipboardSyncState, 'setUploadProgress');
    report(75);
    expect(update).toHaveBeenCalledTimes(1);
    await service.stop();
    report(90);
    expect(update).toHaveBeenCalledTimes(2);
  });
});
