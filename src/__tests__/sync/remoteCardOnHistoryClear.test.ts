import { SyncClipboardClient } from '@/api/clients/SyncClipboardClient';
import { AppState } from 'react-native';
import { localClipboard } from '@/services/clipboard/LocalClipboard';
import { getClientService } from '@/services/client/ClientService';
import { networkAutoSwitchService } from '@/services/NetworkAutoSwitchService';
import { setRemoteClipboard, downloadRemoteClipboard } from '@/services/sync/ClipboardSyncActions';
import { configService } from '@/services/ConfigService';
import {
  getHistorySyncService,
  resetHistorySyncService,
} from '@/services/history/HistorySyncService';
import { getHistoryTransferQueue } from '@/services/history/HistoryTransferQueue';
import { historyService } from '@/services/history/HistoryService';
import { getClipboardChangedHandler } from '@/services/sync/ClipboardChangedHandler';
import { getClipboardSyncService } from '@/services/sync/ClipboardSyncService';
import { setJustUploadedHash } from '@/services/sync/JustSetHash';
import { remoteClipboardMonitor } from '@/services/sync/RemoteClipboardMonitor';
import { clipboardSyncState } from '@/services/sync/SyncState';
import { historyStorage } from '@/storage/HistoryStorage';
import type { ProfileDto } from '@/types/api';
import { createHistoryItem } from '@/types/clipboard';
import { profileDtoToContent } from '@/utils/clipboard/convert';

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
}));

const profile = {
  type: 'Group',
  text: '甲.txt\n乙.txt',
  hash: 'GROUP',
  hasData: true,
  dataName: 'A.zip',
  transferDataHash: 'ZIP-A',
  size: 10,
} satisfies ProfileDto;
const local = {
  ...profileDtoToContent(profile),
  fileName: 'B.zip',
  fileUri: 'file:///history/B.zip',
  transferDataHash: undefined,
};
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const service = getClipboardSyncService();

beforeEach(async () => {
  await configService.importConfig(
    JSON.stringify({
      servers: [{ id: 'a', type: 'syncclipboard', url: 'https://a.example' }],
      activeServerIndex: 0,
      autoDownloadMaxSize: 1,
    })
  );
  jest.spyOn(historyStorage, 'clear').mockResolvedValue(undefined);
  jest
    .spyOn(historyService, 'addRemoteContent')
    .mockImplementation(async (content) =>
      createHistoryItem({ ...content, profileHash: profile.hash, timestamp: 1 })
    );
  jest.spyOn(SyncClipboardClient.prototype, 'getClipboard').mockResolvedValue(profile);
  jest.spyOn(networkAutoSwitchService, 'ensureCurrentServer').mockResolvedValue(undefined);
  jest.spyOn(historyService, 'getItem').mockResolvedValue(null);
  await service.start();
  await remoteClipboardMonitor.refresh();
  await flush();
  clipboardSyncState.setRemoteContent(local);
  clipboardSyncState.setDownloadProgress(local, {
    progress: 0.5,
    bytesTransferred: 1,
    totalBytes: 2,
  });
  setJustUploadedHash(profile.hash);
  jest.clearAllMocks();
});

afterEach(async () => {
  await service.stop();
  await resetHistorySyncService();
  remoteClipboardMonitor.detachClient();
  getClipboardChangedHandler().resetLastRemoteProfileHash();
  clipboardSyncState.setRemoteContent(null);
  jest.restoreAllMocks();
});

it('清空历史后，同一文件组按服务器的 ZIP 重新同步一次', async () => {
  await historyService.clear();
  expect(clipboardSyncState.getState()).toMatchObject({
    remoteContent: null,
    downloadingRemote: false,
    downloadProgress: null,
    loadingRemote: false,
  });
  expect(SyncClipboardClient.prototype.getClipboard).not.toHaveBeenCalled();
  await remoteClipboardMonitor.refresh();
  await flush();
  await remoteClipboardMonitor.refresh();
  await flush();
  expect(clipboardSyncState.getState().remoteContent).toMatchObject({
    fileName: 'A.zip',
    transferDataHash: 'ZIP-A',
  });
  expect(historyService.addRemoteContent).toHaveBeenCalledTimes(1);
});

it('清空历史前发起的拉取迟到时不会写回旧卡片', async () => {
  let finish!: (value: ProfileDto) => void;
  jest.mocked(SyncClipboardClient.prototype.getClipboard).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const pending = remoteClipboardMonitor.refresh();
  await flush();
  await historyService.clear();
  finish({ type: 'Text', text: 'old', hash: 'OLD', hasData: false });
  await pending;
  await flush();
  expect(clipboardSyncState.getState().remoteContent).toBeNull();
  expect(historyService.addRemoteContent).not.toHaveBeenCalled();
});

it('清空历史失败时保留卡片和去重记录', async () => {
  jest.mocked(historyStorage.clear).mockRejectedValueOnce(new Error('storage failed'));
  await expect(historyService.clear()).rejects.toThrow('storage failed');
  await remoteClipboardMonitor.refresh();
  await flush();
  expect(clipboardSyncState.getState().remoteContent).toBe(local);
  expect(historyService.addRemoteContent).not.toHaveBeenCalled();
});

it('清空时取消正在上传的 ZIP，迟到的结果不能覆盖远程卡片', async () => {
  jest
    .spyOn(historyService, 'addLocalContent')
    .mockResolvedValue(
      createHistoryItem({ ...local, profileHash: 'GROUP', timestamp: 1, fileUri: undefined })
    );
  jest.spyOn(getClientService(), 'setRemoteClipboard').mockImplementationOnce(async () => {
    await historyService.clear();
    await remoteClipboardMonitor.refresh();
    await flush();
  });
  await expect(setRemoteClipboard(local, new AbortController().signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(clipboardSyncState.getState().remoteContent?.fileName).toBe('A.zip');
});

it('清空前的下载不能被刷新后的同一附件复用', async () => {
  const content = profileDtoToContent(profile);
  clipboardSyncState.setRemoteContent(content);
  const client = getClientService();
  const download = jest.spyOn(client, 'downloadData').mockImplementationOnce(async () => {
    await historyService.clear();
    await remoteClipboardMonitor.refresh();
    await flush();
    return { ...content, fileUri: 'file:///old/A.zip' };
  });
  await expect(downloadRemoteClipboard(content)).resolves.toBeNull();
  expect(clipboardSyncState.getState().remoteContent?.fileUri).toBeUndefined();
  download.mockResolvedValueOnce({ ...content, fileUri: 'file:///new/A.zip' });
  await downloadRemoteClipboard();
  expect(clipboardSyncState.getState().remoteContent?.fileUri).toBe('file:///new/A.zip');
});

it('清空后沿用原推送订阅，按自动下载设置接收服务器复用的 ZIP', async () => {
  const client = SyncClipboardClient.prototype;
  const subscribe = jest.spyOn(client, 'subscribeRemoteClipboardChanged').mockReturnValue(() => {});
  jest.spyOn(client, 'connectSignalR').mockResolvedValue(undefined);
  await remoteClipboardMonitor.connect();
  const [push] = subscribe.mock.calls[0];
  await configService.updateModule('sync', { autoDownloadMaxSize: 20 });
  const download = jest
    .spyOn(getClientService(), 'downloadData')
    .mockImplementation(async (content) => ({
      ...content,
      fileUri: 'file:///history/A.zip',
    }));
  await historyService.clear();
  push(profile);
  await flush();
  push(profile);
  await flush();
  expect(download).toHaveBeenCalledTimes(1);
  expect(download.mock.calls[0][0].fileName).toBe('A.zip');
  expect(clipboardSyncState.getState().remoteContent?.fileUri).toBe('file:///history/A.zip');
});

it('清空前开始的拉取失败不会覆盖后续成功刷新', async () => {
  let fail!: (error: Error) => void;
  jest.mocked(SyncClipboardClient.prototype.getClipboard).mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      })
  );
  const pending = remoteClipboardMonitor.refresh();
  await flush();
  await historyService.clear();
  await remoteClipboardMonitor.refresh();
  fail(new Error('offline'));
  await pending;
  await flush();
  expect(clipboardSyncState.getState().syncError).toBeNull();
  expect(clipboardSyncState.getState().remoteContent?.fileName).toBe('A.zip');
});

it('清空时取消等待选服的上传，不写历史也不发布', async () => {
  jest
    .mocked(networkAutoSwitchService.ensureCurrentServer)
    .mockImplementationOnce(() => historyService.clear());
  const add = jest.spyOn(historyService, 'addLocalContent');
  const upload = jest.spyOn(getClientService(), 'setRemoteClipboard').mockResolvedValue(undefined);
  await expect(setRemoteClipboard(local, new AbortController().signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(add).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
});

it('清空时取消共享下载和排队上传，后续下载新建任务', async () => {
  const queue = getHistoryTransferQueue();
  const id = 'Group-GROUP';
  const old = queue.enqueue(id, 'download', 'A.zip').task;
  const upload = queue.enqueue(id, 'upload', 'B.zip').task;
  try {
    expect(queue.enqueue(id, 'download', 'A.zip', {}).task).toBe(old);
    await historyService.clear();
    expect(old.abortController.signal.aborted).toBe(true);
    expect(queue.enqueue(id, 'download', 'A.zip').reused).toBe(false);
    expect(upload.abortController.signal.aborted).toBe(true);
  } finally {
    queue.clearQueue();
  }
});

it('清空时取消正在进行的历史同步和整理，之后仍可同步', async () => {
  await configService.updateModule('history', { enableHistorySync: true });
  jest.spyOn(historyStorage, 'getLastSyncTime').mockResolvedValue(null);
  jest
    .spyOn(SyncClipboardClient.prototype, 'subscribeRemoteHistoryChanged')
    .mockReturnValue(() => {});
  jest
    .spyOn(SyncClipboardClient.prototype, 'getHistoryCapabilities')
    .mockResolvedValue({ historyTitle: false, historyTags: false });
  jest.spyOn(SyncClipboardClient.prototype, 'getServerTime').mockResolvedValue(new Date());
  jest.spyOn(SyncClipboardClient.prototype, 'queryRecords').mockResolvedValue([]);
  const sync = getHistorySyncService();
  await sync.ensureInitialized();
  const reorganize = new AbortController();
  sync.setReorganizeAbortController(reorganize);
  let release!: (time: null) => void;
  jest.mocked(historyStorage.getLastSyncTime).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      })
  );
  const pending = sync.syncAll();
  await flush();
  expect(sync.isSyncInProgress()).toBe(true);
  await historyService.clear();
  release(null);
  await expect(pending).resolves.toBe('cancelled');
  expect(reorganize.signal.aborted).toBe(true);
  await expect(sync.waitUntilReady()).resolves.toBe(true);
  expect(SyncClipboardClient.prototype.subscribeRemoteHistoryChanged).toHaveBeenCalledTimes(1);
});

it('清空时正在等待历史服务就绪的传输不会在恢复后重新入队', async () => {
  await configService.updateModule('history', { enableHistorySync: true });
  let release!: (time: null) => void;
  jest
    .spyOn(historyStorage, 'getLastSyncTime')
    .mockResolvedValue(null)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        })
    );
  jest
    .spyOn(SyncClipboardClient.prototype, 'subscribeRemoteHistoryChanged')
    .mockReturnValue(() => {});
  const sync = getHistorySyncService();
  const starting = sync.ensureInitialized();
  await flush();
  const pending = sync.enqueueTransfer('upload', local);
  const fullSync = sync.syncAll();
  await historyService.clear();
  release(null);
  await starting;
  await expect(pending).resolves.toBe(false);
  await expect(fullSync).resolves.toBe('cancelled');
  await expect(sync.waitUntilReady()).resolves.toBe(true);
});

it('清空后按自动同步设置再次复制远程文本，相同通知只处理一次', async () => {
  const previous = AppState.currentState;
  AppState.currentState = 'active';
  const copy = jest.spyOn(localClipboard, 'setClipboardContent').mockResolvedValue(undefined);
  const remote = { type: 'Text', text: 'same', hash: 'SAME', hasData: false } as const;
  try {
    jest.mocked(SyncClipboardClient.prototype.getClipboard).mockResolvedValue(remote);
    await configService.updateModule('sync', { autoSync: false });
    await remoteClipboardMonitor.refresh();
    await flush();
    await configService.updateModule('sync', { autoSync: true });
    await historyService.clear();
    await remoteClipboardMonitor.refresh();
    await flush();
    await remoteClipboardMonitor.refresh();
    await flush();
    expect(copy).toHaveBeenCalledTimes(1);
    expect(copy.mock.calls[0][0].text).toBe('same');
  } finally {
    AppState.currentState = previous;
  }
});
