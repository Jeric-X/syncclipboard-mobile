import { SyncClipboardClient } from '@/api/clients/SyncClipboardClient';
import { abortByUser, DedupedOperation } from '@/utils/DedupedOperation';
import { RecordNotFoundError } from '@/errors';
import { getAPIClient } from '@/services/ClientFactory';
import {
  getHistorySyncService,
  resetHistorySyncService,
} from '@/services/history/HistorySyncService';
import {
  getHistoryTransferQueue,
  resetHistoryTransferQueue,
} from '@/services/history/HistoryTransferQueue';
import {
  cancelUploadLocalClipboard,
  uploadLocalClipboard,
  setRemoteClipboard,
} from '@/services/sync/ClipboardSyncActions';
import { clipboardSyncState } from '@/services/sync/SyncState';
import { createHistoryItem, type ClipboardContent } from '@/types/clipboard';

jest.mock('@/services/ClientFactory', () => ({
  getAPIClient: jest.fn(),
  subscribeActiveClientChange: () => () => {},
}));
jest.mock('@/services/ConfigService', () => ({
  configService: {
    getModule: async () => ({ enableHistorySync: true }),
    getActiveServer: async () => ({ type: 'syncclipboard' }),
    subscribeModule: () => () => {},
  },
}));
jest.mock('@/services/history/HistoryService', () => ({
  historyService: {
    addLocalContent: jest.fn(),
    addChangeCallback: jest.fn(),
    removeChangeCallback: jest.fn(),
  },
}));
jest.mock('@/storage/HistoryStorage', () => ({
  HistoryStorage: { getInstance: () => mockStorage },
}));
jest.mock('@/services/NetworkAutoSwitchService', () => ({
  networkAutoSwitchService: { ensureCurrentServer: async () => {} },
}));
jest.mock('@/services/sync/RemoteClipboardMonitor', () => ({
  remoteClipboardMonitor: { addCallback: jest.fn() },
}));
jest.mock('@/services/clipboard/ClipboardMonitor', () => ({
  clipboardMonitor: {
    getLastContent: () => mockDisplayed,
    addCallback: (callback: () => void) => mockChanges.add(callback),
    removeCallback: (callback: () => void) => mockChanges.delete(callback),
  },
}));
jest.mock('@/services/clipboard/LocalClipboard', () => ({ localClipboard: {} }));

const mockFile: ClipboardContent = {
  type: 'File',
  profileHash: 'A',
  text: 'A',
  fileName: 'A',
  hasData: true,
  fileUri: 'file:///A',
};
const mockChanges = new Set<() => void>();
let mockDisplayed = mockFile;
const mockStorage = {
  getLastSyncTime: async () => null,
  getItem: async (hash: string) =>
    createHistoryItem({ ...mockFile, profileHash: hash, timestamp: 1 }),
  updateSyncStatus: jest.fn(),
};
const upload = jest.fn();
const publish = jest.fn();
const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));
function holdUpload() {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  upload.mockReturnValueOnce(pending);
  return finish;
}

beforeEach(async () => {
  mockDisplayed = mockFile;
  jest.clearAllMocks();
  const api = Object.assign(Object.create(SyncClipboardClient.prototype) as SyncClipboardClient, {
    subscribeRemoteHistoryChanged: () => () => {},
    getRecord: jest.fn().mockRejectedValue(new RecordNotFoundError('A')),
    uploadRecord: upload,
    putClipboard: publish,
  });
  jest.mocked(getAPIClient).mockResolvedValue(api);
  await getHistorySyncService().ensureInitialized();
});
afterEach(async () => {
  await resetHistorySyncService();
  resetHistoryTransferQueue();
  jest.useRealTimers();
  upload.mockReset();
});

const enqueueHistory = () => getHistorySyncService().enqueueTransfer('upload', mockFile);
const captureError = (error: unknown) => error;

it.each(['历史页先发起', '首页先发起'])(
  '%s，首页手动取消后立即重试不受旧上传影响',
  async (order) => {
    const finishOld = holdUpload();
    const finishNew = holdUpload();
    const queue = getHistoryTransferQueue();
    if (order === '历史页先发起') {
      await enqueueHistory();
    }
    const first = uploadLocalClipboard().catch(captureError);
    await nextTurn();
    if (order === '首页先发起') {
      await enqueueHistory();
    }
    const [old] = queue.getActiveTasks();
    expect(upload).toHaveBeenCalledTimes(1);
    cancelUploadLocalClipboard();
    expect(old.abortController.signal.aborted).toBe(true);
    expect(queue.getActiveCount()).toBe(0);
    const retry = uploadLocalClipboard();
    await nextTurn();
    expect(upload).toHaveBeenCalledTimes(2);
    expect(clipboardSyncState.getState().uploadingClipboard).toBe(true);
    finishOld();
    await nextTurn();
    expect(await first).toMatchObject({ name: 'AbortError' });
    expect(queue.getActiveCount()).toBe(1);
    expect(publish).not.toHaveBeenCalled();
    finishNew();
    await expect(retry).resolves.toBe(true);
    expect(publish).toHaveBeenCalledTimes(1);
  }
);

it.each(['历史页先发起', '首页先发起'])(
  '%s，新内容只结束旧剪贴板等待，保留历史上传',
  async (order) => {
    const finish = holdUpload();
    if (order === '历史页先发起') {
      await enqueueHistory();
    }
    const first = uploadLocalClipboard().catch(captureError);
    await nextTurn();
    if (order === '首页先发起') {
      await enqueueHistory();
    }
    const [old] = getHistoryTransferQueue().getActiveTasks();
    const finishSecond = holdUpload();
    const second = uploadLocalClipboard({ ...mockFile, profileHash: 'B', text: 'B' });
    await nextTurn();
    expect(old.abortController.signal.aborted).toBe(false);
    await expect(Promise.race([first, nextTurn()])).resolves.toMatchObject({ name: 'AbortError' });
    expect(clipboardSyncState.getState().uploadingClipboard).toBe(true);
    finish();
    await expect(old.awaiter).resolves.toMatchObject({ profileHash: 'A' });
    finishSecond();
    await expect(second).resolves.toBe(true);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({ hash: 'B' }),
      expect.any(AbortSignal)
    );
  }
);

it('首页在加入历史上传前点取消，也会停止同一附件', async () => {
  const finish = holdUpload();
  await enqueueHistory();
  await nextTurn();
  const [task] = getHistoryTransferQueue().getActiveTasks();
  const joining = uploadLocalClipboard().catch(captureError);
  cancelUploadLocalClipboard();
  finish();
  expect(await joining).toMatchObject({ name: 'AbortError' });
  await expect(task.awaiter).rejects.toMatchObject({ name: 'AbortError' });
});

it('首页取消卡片里的历史上传 A 不会停止单独分享的 B', async () => {
  const finishA = holdUpload();
  const finishB = holdUpload();
  await enqueueHistory();
  await nextTurn();
  const [task] = getHistoryTransferQueue().getActiveTasks();
  const share = setRemoteClipboard(
    { ...mockFile, profileHash: 'B', text: 'B' },
    new AbortController().signal
  ).catch(captureError);
  await nextTurn();
  cancelUploadLocalClipboard();
  finishA();
  finishB();
  await expect(task.awaiter).rejects.toMatchObject({ name: 'AbortError' });
  await expect(share).resolves.toBe(true);
});

it('本地 A 上传中切换到历史上传 B，首页取消只停止 B', async () => {
  const finishA = holdUpload();
  const finishB = holdUpload();
  const first = uploadLocalClipboard().catch(captureError);
  await nextTurn();
  mockDisplayed = { ...mockFile, profileHash: 'B', text: 'B' };
  await getHistorySyncService().enqueueTransfer('upload', mockDisplayed);
  await nextTurn();
  const [, second] = getHistoryTransferQueue().getActiveTasks();
  cancelUploadLocalClipboard();
  finishA();
  finishB();
  await expect(second.awaiter).rejects.toMatchObject({ name: 'AbortError' });
  await expect(first).resolves.toBe(true);
});

it('快捷页在加入历史上传前主动取消也会停止同一附件', async () => {
  const finish = holdUpload();
  await enqueueHistory();
  await nextTurn();
  const [task] = getHistoryTransferQueue().getActiveTasks();
  const caller = new AbortController();
  const quick = setRemoteClipboard(mockFile, caller.signal).catch(captureError);
  abortByUser(caller);
  finish();
  expect(await quick).toMatchObject({ name: 'AbortError' });
  await expect(task.awaiter).rejects.toMatchObject({ name: 'AbortError' });
});

it('分享 B 取代剪贴板上传 A 后，首页仍可取消继续传输的历史 A', async () => {
  const finishA = holdUpload();
  const finishB = holdUpload();
  await enqueueHistory();
  const home = uploadLocalClipboard().catch(captureError);
  await nextTurn();
  const [task] = getHistoryTransferQueue().getActiveTasks();
  const share = setRemoteClipboard(
    { ...mockFile, profileHash: 'B', text: 'B' },
    new AbortController().signal
  ).catch(captureError);
  expect(await home).toMatchObject({ name: 'AbortError' });
  expect(clipboardSyncState.getState().uploadingClipboard).toBe(true);
  cancelUploadLocalClipboard();
  finishA();
  finishB();
  await expect(task.awaiter).rejects.toMatchObject({ name: 'AbortError' });
  await expect(share).resolves.toBe(true);
  expect(clipboardSyncState.getState().uploadingClipboard).toBe(false);
});

it('保留的历史 A 结束时不会清空当前历史 C 的上传状态', async () => {
  const finishA = holdUpload();
  await enqueueHistory();
  const home = uploadLocalClipboard().catch(captureError);
  await nextTurn();
  await setRemoteClipboard({ ...mockFile, profileHash: 'B' }, new AbortController().signal);
  await home;
  const finishC = holdUpload();
  const other = { ...mockFile, profileHash: 'C' };
  await getHistorySyncService().enqueueTransfer('upload', other);
  await nextTurn();
  upload.mock.calls.at(-1)?.[3]({ bytesTransferred: 3, totalBytes: 10, progress: 0.3 });
  clipboardSyncState.setUploadProgress({ bytesTransferred: 5, totalBytes: 10, progress: 0.5 });
  mockDisplayed = other;
  mockChanges.forEach((callback) => callback());
  expect(clipboardSyncState.getState().uploadProgress).toEqual({
    bytesTransferred: 3,
    totalBytes: 10,
    progress: 0.3,
  });
  finishA();
  await nextTurn();
  expect(clipboardSyncState.getState().uploadingClipboard).toBe(true);
  finishC();
  await nextTurn();
});

it('等待重试期间复制其他内容，首页立即释放旧上传状态', async () => {
  upload.mockRejectedValueOnce(new Error('offline'));
  await expect(uploadLocalClipboard()).rejects.toThrow('offline');
  mockDisplayed = { ...mockFile, profileHash: 'C' };
  mockChanges.forEach((callback) => callback());
  expect(clipboardSyncState.getState().uploadingClipboard).toBe(false);
  expect(mockChanges.size).toBe(0);
});

it('等待重试时首页可取消，同一附件不会再发起上传', async () => {
  jest.useFakeTimers({ doNotFake: ['setImmediate'] });
  upload.mockImplementationOnce(async (_dto, _uri, _signal, report) => {
    report({ bytesTransferred: 10, totalBytes: 10, progress: 1 });
    throw new Error('offline');
  });
  await expect(uploadLocalClipboard()).rejects.toThrow('offline');
  expect(clipboardSyncState.getState().uploadingClipboard).toBe(true);
  expect(clipboardSyncState.getState().uploadProgress).toBeNull();
  cancelUploadLocalClipboard();
  await jest.advanceTimersByTimeAsync(3100);
  expect(upload).toHaveBeenCalledTimes(1);
  expect(clipboardSyncState.getState().uploadingClipboard).toBe(false);
});

it('取消回调中立即重提相同附件，新任务不会被同一次取消误伤', async () => {
  const finishOld = holdUpload();
  const finishNew = holdUpload();
  const first = uploadLocalClipboard().catch(captureError);
  await nextTurn();
  const queue = getHistoryTransferQueue();
  const [old] = queue.getActiveTasks();
  queue.onTaskStatusChanged((task) => {
    if (task === old && task.status === 'cancelled') {
      queue.enqueue('File-A', 'upload', 'A', {});
    }
  });
  cancelUploadLocalClipboard();
  finishOld();
  await nextTurn();
  expect(await first).toMatchObject({ name: 'AbortError' });
  expect(queue.getActiveCount()).toBe(1);
  const [replacement] = queue.getActiveTasks();
  finishNew();
  await expect(replacement.awaiter).resolves.toMatchObject({ profileHash: 'A' });
});

it('剪贴板换成未上传的 B，首页取消仍能停止共享中的 A', async () => {
  const finish = holdUpload();
  await enqueueHistory();
  const home = uploadLocalClipboard().catch(captureError);
  await nextTurn();
  const [task] = getHistoryTransferQueue().getActiveTasks();
  mockDisplayed = { ...mockFile, profileHash: 'B' };
  cancelUploadLocalClipboard();
  finish();
  expect(await home).toMatchObject({ name: 'AbortError' });
  await expect(task.awaiter).rejects.toMatchObject({ name: 'AbortError' });
});

it('首页仅显示历史上传时也能取消', async () => {
  const finish = holdUpload();
  await enqueueHistory();
  await nextTurn();
  const [task] = getHistoryTransferQueue().getActiveTasks();
  cancelUploadLocalClipboard();
  finish();
  await expect(task.awaiter).rejects.toMatchObject({ name: 'AbortError' });
});

it.each([true, false])(
  '快捷上传复用历史任务时，仅主动取消会中断传输（主动取消 %s）',
  async (manual) => {
    const finish = holdUpload();
    await enqueueHistory();
    const caller = new AbortController();
    const result = setRemoteClipboard(mockFile, caller.signal).catch(captureError);
    await nextTurn();
    const [task] = getHistoryTransferQueue().getActiveTasks();
    if (manual) {
      abortByUser(caller);
    } else {
      caller.abort();
    }
    expect(task.abortController.signal.aborted).toBe(manual);
    finish();
    expect(await result).toMatchObject({ name: 'AbortError' });
    await task.awaiter.catch(captureError);
    expect(task.status).toBe(manual ? 'cancelled' : 'completed');
    expect(publish).not.toHaveBeenCalled();
  }
);

it('仅由剪贴板发起时，新内容仍会停止旧上传', async () => {
  const finish = holdUpload();
  const first = uploadLocalClipboard().catch(captureError);
  await nextTurn();
  const [old] = getHistoryTransferQueue().getActiveTasks();
  await uploadLocalClipboard({ ...mockFile, profileHash: 'B', text: 'B' });
  expect(old.abortController.signal.aborted).toBe(true);
  finish();
  expect(await first).toMatchObject({ name: 'AbortError' });
  expect(publish).toHaveBeenCalledTimes(1);
});

it.each([true, false])(
  '快捷页加入同一剪贴板上传后，手动取消与卸载分开处理（主动取消 %s）',
  async (manual) => {
    const finish = holdUpload();
    await enqueueHistory();
    const home = uploadLocalClipboard().catch(captureError);
    await nextTurn();
    const caller = new AbortController();
    const quick = setRemoteClipboard(mockFile, caller.signal).catch(captureError);
    if (manual) {
      abortByUser(caller);
    } else {
      caller.abort();
    }
    finish();
    const results = await Promise.all([home, quick]);
    if (manual) {
      expect(results).toMatchObject([{ name: 'AbortError' }, { name: 'AbortError' }]);
      expect(publish).not.toHaveBeenCalled();
    } else {
      expect(results).toEqual([true, true]);
    }
  }
);

it('历史上传失败后剪贴板提前重试，被新内容取代时仍保留历史上传', async () => {
  upload.mockRejectedValueOnce(new Error('offline'));
  const finish = holdUpload();
  await enqueueHistory();
  await nextTurn();
  const first = uploadLocalClipboard().catch(captureError);
  await nextTurn();
  const [retry] = getHistoryTransferQueue().getActiveTasks();
  await uploadLocalClipboard({ ...mockFile, profileHash: 'B', text: 'B' });
  finish();
  expect(await first).toMatchObject({ name: 'AbortError' });
  await expect(retry.awaiter).resolves.toMatchObject({ profileHash: 'A' });
});

it('其他共享操作默认不转发加入者的手动取消', async () => {
  const refresh = new DedupedOperation<string, string>((a, b) => a === b);
  const controller = new AbortController();
  const run = jest.fn(async (signal: AbortSignal) => {
    await nextTurn();
    return signal.aborted ? 'cancelled' : 'fresh';
  });
  const owner = refresh.execute('remote', undefined, null, run);
  const joined = refresh.execute('remote', undefined, controller.signal, run);
  abortByUser(controller);
  await expect(Promise.all([owner, joined])).resolves.toEqual(['fresh', 'fresh']);
  expect(run).toHaveBeenCalledTimes(1);
});

it('首次失败后，加入自动重试的上传等待本次结果', async () => {
  jest.useFakeTimers({ doNotFake: ['setImmediate'] });
  upload.mockRejectedValueOnce(new Error('offline'));
  const finish = holdUpload();
  await expect(uploadLocalClipboard()).rejects.toThrow('offline');
  await jest.advanceTimersByTimeAsync(3100);
  expect(upload).toHaveBeenCalledTimes(2);
  const joined = setRemoteClipboard(mockFile, new AbortController().signal).catch(captureError);
  await nextTurn();
  finish();
  await expect(joined).resolves.toBe(true);
  expect(upload).toHaveBeenCalledTimes(2);
  expect(publish).toHaveBeenCalledTimes(1);
});
