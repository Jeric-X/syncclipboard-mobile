import { WebDAVClient } from '@/api/clients/WebDAVClient';
import { RemoteClipboardMonitorTask } from '@/longRunningTask/RemoteClipboardMonitorTask';
import { configService } from '@/services/ConfigService';
import { getClipboardSyncService } from '@/services/sync/ClipboardSyncService';
import { setJustUploadedHash } from '@/services/sync/JustSetHash';
import { remoteClipboardMonitor } from '@/services/sync/RemoteClipboardMonitor';
import { clipboardSyncState } from '@/services/sync/SyncState';
import type { ProfileDto } from '@/types/api';

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
}));
jest.mock('native-timer', () => ({
  setTimer: jest.fn(() => 'poll'),
  clearTimer: jest.fn(),
}));
jest.mock('@/services/history/HistoryService', () => ({
  historyService: {
    addChangeCallback: jest.fn(),
    addRemoteContent: jest.fn(async () => ({})),
  },
}));

const task = new RemoteClipboardMonitorTask();
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const profile = (text: string): ProfileDto => ({ type: 'Text', text, hash: text, hasData: false });
const oldFile = { type: 'File', text: 'old.zip', fileName: 'old.zip', hasData: true } as const;

beforeEach(async () => {
  await configService.importConfig(
    JSON.stringify({
      servers: ['a', 'b', 'c'].map((id) => ({
        id,
        type: 'webdav',
        url: 'https://' + id + '.example',
      })),
      activeServerIndex: 0,
      autoSync: false,
    })
  );
  jest.spyOn(WebDAVClient.prototype, 'getClipboard').mockResolvedValue(profile('A'));
  await getClipboardSyncService().start();
  await task.start();
  await flush();
  clipboardSyncState.setRemoteContent(oldFile);
  clipboardSyncState.setDownloadProgress(oldFile, {
    progress: 0.5,
    bytesTransferred: 1,
    totalBytes: 2,
  });
});

afterEach(async () => {
  await task.stop();
  await getClipboardSyncService().stop();
  jest.restoreAllMocks();
});

it('改名保留卡片，切服立即清空附件和进度，新服务器内容与上次上传相同也结束加载', async () => {
  await configService.updateServer(0, { name: 'Home' });
  await task.onConfigChanged();
  expect(clipboardSyncState.getState()).toMatchObject({
    remoteContent: oldFile,
    downloadingRemote: true,
    loadingRemote: false,
  });

  setJustUploadedHash('B');
  jest.mocked(WebDAVClient.prototype.getClipboard).mockResolvedValue(profile('B'));
  await configService.setActiveServerById('b');
  expect(clipboardSyncState.getState()).toMatchObject({
    remoteContent: null,
    downloadingRemote: false,
    downloadProgress: null,
    loadingRemote: true,
  });
  await task.onConfigChanged();
  await flush();
  expect(clipboardSyncState.getState()).toMatchObject({
    remoteContent: { text: 'B' },
    loadingRemote: false,
  });
});

it('连续切服忽略旧请求错误，新请求失败保留加载和错误提示，重试成功后展示新内容', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  let fail!: (error: Error) => void;
  jest
    .mocked(WebDAVClient.prototype.getClipboard)
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        })
    )
    .mockRejectedValueOnce(new Error('offline'));
  await configService.setActiveServerById('b');
  await task.onConfigChanged();
  await flush();
  await configService.setActiveServerById('c');
  fail(new Error('old'));
  await flush();
  expect(clipboardSyncState.getState()).toMatchObject({
    remoteContent: null,
    loadingRemote: true,
    syncError: null,
  });
  await task.onConfigChanged();
  await flush();
  expect(clipboardSyncState.getState()).toMatchObject({
    remoteContent: null,
    loadingRemote: true,
    syncError: { title: '服务器连接断开' },
  });

  jest.mocked(WebDAVClient.prototype.getClipboard).mockResolvedValueOnce(profile('C'));
  await remoteClipboardMonitor.refresh();
  await flush();
  expect(clipboardSyncState.getState()).toMatchObject({
    remoteContent: { text: 'C' },
    loadingRemote: false,
    syncError: null,
  });
});

it('当前读取被取消时保持加载，不提示连接错误', async () => {
  await configService.setActiveServerById('b');
  const cancelled = Object.assign(new Error('cancelled'), { name: 'AbortError' });
  jest.mocked(WebDAVClient.prototype.getClipboard).mockRejectedValueOnce(cancelled);
  await remoteClipboardMonitor.refresh();
  expect(clipboardSyncState.getState()).toMatchObject({
    remoteContent: null,
    loadingRemote: true,
    syncError: null,
  });
});

it.each(['AbortError', 'Error'])(
  '暂停订阅期间的 %s 不结束卡片加载，恢复后由当前读取更新',
  async (name) => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    await configService.setActiveServerById('b');
    await getClipboardSyncService().stop();
    jest
      .mocked(WebDAVClient.prototype.getClipboard)
      .mockRejectedValueOnce(Object.assign(new Error('interrupted'), { name }))
      .mockResolvedValueOnce(profile('B'));
    await remoteClipboardMonitor.refresh();
    expect(clipboardSyncState.getState().loadingRemote).toBe(true);

    await getClipboardSyncService().start();
    await task.onForeground();
    await flush();
    expect(clipboardSyncState.getState()).toMatchObject({
      remoteContent: { text: 'B' },
      loadingRemote: false,
      syncError: null,
    });
  }
);

it('新服务器剪贴板为空时结束加载', async () => {
  jest
    .mocked(WebDAVClient.prototype.getClipboard)
    .mockResolvedValue({ type: 'Text', text: '', hasData: false });
  await configService.setActiveServerById('b');
  await task.onConfigChanged();
  await flush();
  expect(clipboardSyncState.getState()).toMatchObject({
    remoteContent: { text: '' },
    loadingRemote: false,
  });
});

it('暂停订阅时已读过新服务器内容，恢复后相同内容仍会显示', async () => {
  await getClipboardSyncService().stop();
  await configService.setActiveServerById('b');
  jest.mocked(WebDAVClient.prototype.getClipboard).mockResolvedValue(profile('B'));
  await remoteClipboardMonitor.fetchLatest();
  expect(clipboardSyncState.getState().loadingRemote).toBe(true);

  await getClipboardSyncService().start();
  await task.onForeground();
  await flush();
  expect(clipboardSyncState.getState()).toMatchObject({
    remoteContent: { text: 'B' },
    loadingRemote: false,
  });
});

it('加载中取消选择服务器，清空卡片并停止加载', async () => {
  await configService.setActiveServerById('b');
  await configService.setActiveServerById(null);
  expect(clipboardSyncState.getState()).toMatchObject({
    remoteContent: null,
    loadingRemote: false,
  });
});
