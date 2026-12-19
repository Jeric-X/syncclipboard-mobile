import {
  cancelClipboardTransfer,
  uploadLocalClipboard,
  downloadRemoteClipboard,
} from '@/services/sync/ClipboardSyncActions';
import { getClientService } from '@/services/client/ClientService';
import { historyService } from '@/services/history/HistoryService';
import { networkAutoSwitchService } from '@/services/NetworkAutoSwitchService';
import { createTransferQueueChangedHandler } from '@/services/sync/historyTransferQueueChangedHandler';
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
      await handle({ ...task, profileId: 'Image-BB', status: 'running', progress: 25 });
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
  await handle({ ...task, profileId: 'File-AA', status: 'running', progress: 25 });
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
    await handle({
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
  await handle({ ...task, type: 'upload', profileId: 'File-AA', status: 'running', progress: 25 });
  clipboardSyncState.setUploadProgress(image, progress);
  expect(clipboardSyncState.getState().uploadProgress?.progress).toBe(0.25);
});

describe('自动同步暂停期间的传输', () => {
  const service = getClipboardSyncService();
  const queue = getHistoryTransferQueue();
  let notify: Parameters<IHistoryAPI['uploadRecord']>[3];
  let finish: () => void;
  let transfer: Promise<ClipboardContent> | undefined;

  beforeEach(async () => {
    jest.spyOn(configService, 'getConfig').mockResolvedValue(DEFAULT_APP_CONFIG);
    await service.start();
    clipboardSyncState.clearDownloadState();
  });

  async function startTransfer(type: TransferTask['type']) {
    useLocalClipboardStore.getState().setCurrentContentDisplay(image);
    jest.spyOn(historyStorage, 'mergeRemoteHistory').mockResolvedValue(undefined);
    jest.spyOn(historyStorage, 'updateItem').mockResolvedValue(undefined);
    if (type === 'download') {
      jest
        .mocked(historyStorage.getItem)
        .mockResolvedValueOnce(createHistoryItem({ ...image, timestamp: 1 }));
    }
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const uploadRecord: IHistoryAPI['uploadRecord'] = async (record, _uri, _signal, progress) => {
      notify = progress;
      await pending;
      return record;
    };
    const downloadData: IHistoryAPI['downloadData'] = async (_id, uri, _signal, progress) => {
      notify = progress;
      await pending;
      return uri;
    };
    queue.setHistoryAPI({
      getHistoryCapabilities: async () => ({ historyTitle: false, historyTags: false }),
      getRecord: jest.fn().mockResolvedValue({ isDeleted: true }),
      uploadRecord,
      downloadData,
    } as unknown as IHistoryAPI);
    transfer = queue.enqueue(task.profileId, type, image.text, {}).task.awaiter;
    await new Promise<void>((resolve) => setImmediate(resolve));
    report(25);
    const state = clipboardSyncState.getState();
    const initial = type === 'upload' ? state.uploadProgress : state.downloadProgress;
    expect(initial?.progress).toBe(0.25);
    await service.stop();
  }

  function report(percent: number) {
    notify?.({ progress: percent / 100, bytesTransferred: percent, totalBytes: 100 });
  }

  async function completeTransfer() {
    finish();
    await transfer;
    // 队列先结束等待，完成回调随后异步读取已登记的附件路径。
    await new Promise<void>((resolve) => setImmediate(resolve));
    transfer = undefined;
  }

  afterEach(async () => {
    if (transfer) {
      await completeTransfer();
    }
    notify = undefined;
    await service.stop();
    queue.setHistoryAPI(null);
  });

  it('历史上传在后台完成后，回到前台没有残留的上传进度', async () => {
    await startTransfer('upload');
    await completeTransfer();
    await service.start();
    expect(clipboardSyncState.getState()).toMatchObject({
      uploadingClipboard: false,
      uploadProgress: null,
    });
  });

  it('历史下载在后台完成后，回到前台显示已下载的文件', async () => {
    await startTransfer('download');
    await completeTransfer();
    await service.start();
    expect(clipboardSyncState.getState()).toMatchObject({
      downloadingRemote: false,
      downloadProgress: null,
      remoteContent: { ...image, fileUri },
    });
  });

  it('下载完成后仍在后台，历史同步删除附件时清除失效路径', async () => {
    await startTransfer('download');
    await completeTransfer();
    expect(clipboardSyncState.getState().remoteContent?.fileUri).toBe(fileUri);
    const deleted = createHistoryItem({ ...image, timestamp: 1, isDeleted: true });
    historyStorage['notifyChangeBatch']([deleted], 'update');
    await service.start();
    expect(clipboardSyncState.getState().remoteContent?.fileUri).toBeUndefined();
  });

  it('后台下载期间切换附件，旧任务的进度和路径不会写给新附件', async () => {
    await startTransfer('download');
    const next = { ...image, profileHash: 'BB' };
    clipboardSyncState.setRemoteContent(next);
    report(80);
    expect(clipboardSyncState.getState().downloadProgress).toBeNull();
    await completeTransfer();
    await service.start();
    expect(clipboardSyncState.getState().remoteContent).toEqual(next);
  });

  it.each(['upload', 'download'] as const)(
    '历史任务 %s 在后台继续时，回到前台保留最新进度',
    async (type) => {
      await startTransfer(type);
      report(50);
      expect(service.isStarted()).toBe(false);
      await service.start();
      const state = clipboardSyncState.getState();
      if (type === 'upload') {
        expect(state).toMatchObject({
          uploadingClipboard: true,
          uploadProgress: { progress: 0.5 },
        });
      } else {
        expect(state).toMatchObject({
          downloadingRemote: true,
          downloadProgress: { progress: 0.5 },
        });
      }
    }
  );

  it.each(['upload', 'download'] as const)(
    '反复暂停和恢复后，历史任务 %s 每次进度只更新一次',
    async (type) => {
      await startTransfer(type);
      await service.start();
      await service.stop();
      await service.start();
      const update = jest.fn();
      const unsubscribe = clipboardSyncState.subscribe(update);
      try {
        report(75);
        expect(update).toHaveBeenCalledTimes(1);
        await service.stop();
        update.mockClear();
        report(90);
        expect(update).toHaveBeenCalledTimes(1);
      } finally {
        unsubscribe();
      }
    }
  );

  it('暂停同步不清除首页直接下载的进度，完成后正常清理', async () => {
    jest.spyOn(historyService, 'getItem').mockResolvedValue(null);
    jest.spyOn(networkAutoSwitchService, 'ensureCurrentServer').mockResolvedValue(undefined);
    jest
      .spyOn(getClientService(), 'downloadData')
      .mockImplementation(async (_content, progress) => {
        progress?.({ progress: 0.5, bytesTransferred: 50, totalBytes: 100 });
        await service.stop();
        expect(clipboardSyncState.getState().downloadProgress?.progress).toBe(0.5);
        return { ...image, fileUri };
      });
    await downloadRemoteClipboard(image);
    expect(clipboardSyncState.getState()).toMatchObject({
      downloadingRemote: false,
      downloadProgress: null,
      remoteContent: { ...image, fileUri },
    });
  });
});
