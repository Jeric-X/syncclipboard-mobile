import { SyncClipboardClient } from '@/api/clients/SyncClipboardClient';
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
  cancelClipboardTransfer,
  setRemoteClipboard,
  uploadLocalClipboard,
} from '@/services/sync/ClipboardSyncActions';
import type { ClipboardContent } from '@/types/clipboard';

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
  HistoryStorage: {
    getInstance: () => ({
      getLastSyncTime: async () => null,
      getItem: async (hash: string) => ({ ...mockFile, profileHash: hash, timestamp: 1 }),
      mergeRemoteHistory: jest.fn(),
    }),
  },
}));
jest.mock('@/services/NetworkAutoSwitchService', () => ({
  networkAutoSwitchService: { ensureCurrentServer: async () => {} },
}));
jest.mock('@/services/sync/RemoteClipboardMonitor', () => ({
  remoteClipboardMonitor: { addCallback: jest.fn(), markUploaded: jest.fn() },
}));
jest.mock('@/services/clipboard/ClipboardMonitor', () => ({
  clipboardMonitor: { getLastContent: () => mockFile, addCallback: jest.fn() },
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
const upload = jest.fn();
const publish = jest.fn();
const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));
function holdUpload() {
  let finish!: () => void;
  upload.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    })
  );
  return finish;
}

beforeEach(async () => {
  const api = Object.assign(Object.create(SyncClipboardClient.prototype) as SyncClipboardClient, {
    subscribeRemoteHistoryChanged: () => () => {},
    getHistoryCapabilities: async () => ({ historyTitle: false, historyTags: false }),
    getRecord: jest.fn().mockRejectedValue(new RecordNotFoundError('A')),
    uploadRecord: async (...args: Parameters<SyncClipboardClient['uploadRecord']>) => {
      await upload(...args);
      return args[0];
    },
    putClipboard: publish,
  });
  jest.mocked(getAPIClient).mockResolvedValue(api);
  await getHistorySyncService().ensureInitialized();
});
afterEach(async () => {
  await resetHistorySyncService();
  resetHistoryTransferQueue();
  jest.useRealTimers();
  jest.resetAllMocks();
});

const historyUpload = () => getHistorySyncService().enqueueTransfer('upload', mockFile);

it.each([true, false])('替换剪贴板保留历史上传（历史先发起 %s）', async (historyFirst) => {
  const finish = holdUpload();
  if (historyFirst) {
    await historyUpload();
  }
  const home = expect(uploadLocalClipboard()).rejects.toMatchObject({ name: 'AbortError' });
  await nextTurn();
  if (!historyFirst) {
    await historyUpload();
  }
  const [task] = getHistoryTransferQueue().getActiveTasks();
  await uploadLocalClipboard({ ...mockFile, profileHash: 'B', text: 'B' });
  await home;
  expect(task.abortController.signal.aborted).toBe(false);
  finish();
  await expect(task.awaiter).resolves.toMatchObject({ profileHash: 'A' });
  expect(publish).toHaveBeenCalledTimes(1);
  expect(publish).toHaveBeenCalledWith(
    expect.objectContaining({ hash: 'B' }),
    expect.any(AbortSignal)
  );
});

it('首页取消同一历史上传，立即重试不受旧任务影响', async () => {
  const finishOld = holdUpload();
  const finishNew = holdUpload();
  await historyUpload();
  const home = expect(uploadLocalClipboard()).rejects.toMatchObject({ name: 'AbortError' });
  await nextTurn();
  const queue = getHistoryTransferQueue();
  const [old] = queue.getActiveTasks();
  cancelClipboardTransfer('upload', { ...mockFile, profileHash: 'B' });
  cancelClipboardTransfer('download', mockFile);
  expect(old.abortController.signal.aborted).toBe(false);
  cancelClipboardTransfer('upload', mockFile);
  expect(old.abortController.signal.aborted).toBe(true);
  const retry = uploadLocalClipboard();
  await nextTurn();
  finishOld();
  await home;
  expect(queue.getActiveCount()).toBe(1);
  finishNew();
  await expect(retry).resolves.toBe(true);
  expect(upload).toHaveBeenCalledTimes(2);
});

it.each([true, false])('快捷页复用历史上传，区分手动取消与卸载（手动 %s）', async (manual) => {
  const finish = holdUpload();
  await historyUpload();
  const caller = new AbortController();
  const quick = expect(setRemoteClipboard(mockFile, caller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  await nextTurn();
  const [task] = getHistoryTransferQueue().getActiveTasks();
  if (manual) {
    cancelClipboardTransfer('upload', mockFile);
  }
  caller.abort();
  await quick;
  expect(task.abortController.signal.aborted).toBe(manual);
  finish();
  await task.awaiter.catch(() => {});
  expect(publish).not.toHaveBeenCalled();
});

it.each([true, false])('加入首次失败后的重试（中途替换 %s）', async (replace) => {
  jest.useFakeTimers({ doNotFake: ['setImmediate'] });
  upload.mockRejectedValueOnce(new Error('offline'));
  const finish = holdUpload();
  await expect(uploadLocalClipboard()).rejects.toThrow('offline');
  const statuses: string[] = [];
  getHistoryTransferQueue().onTaskStatusChanged((task) => statuses.push(task.status));
  await jest.advanceTimersByTimeAsync(3100);
  expect(statuses).toEqual(['pending', 'running']);
  expect(upload).toHaveBeenCalledTimes(2);
  const [retry] = getHistoryTransferQueue().getActiveTasks();
  const joined = setRemoteClipboard(mockFile, new AbortController().signal);
  await nextTurn();
  if (replace) {
    const cancelled = expect(joined).rejects.toMatchObject({ name: 'AbortError' });
    await uploadLocalClipboard({ type: 'Text', text: 'B', profileHash: 'B', hasData: false });
    await cancelled;
    expect(retry.abortController.signal.aborted).toBe(true);
  } else {
    finish();
    await expect(joined).resolves.toBe(true);
  }
  expect(upload).toHaveBeenCalledTimes(2);
});
