import { nativeCalculateFileHash } from 'native-util';
import { SyncClipboardClient } from '@/api/clients/SyncClipboardClient';
import { downloadRemoteClipboard } from '@/services/sync/ClipboardSyncActions';
import { ClipboardChangedHandler } from '@/services/sync/ClipboardChangedHandler';
import { remoteClipboardMonitor } from '@/services/sync/RemoteClipboardMonitor';
import { clipboardSyncState } from '@/services/sync/SyncState';
import { isSameDownload } from '@/services/sync/clipboardTransfer';
import { getAPIClient } from '@/services/ClientFactory';
import { downloadForStorage } from '@/services/client/StorageClient';
import { historyService } from '@/services/history/HistoryService';
import { profileDtoToContent } from '@/utils/clipboard/convert';
import type { ProfileDto } from '@/types/api';

jest.mock('@/services/sync/ClipboardSyncActions', () => ({
  ...jest.requireActual('@/services/sync/clipboardTransfer'),
  downloadRemoteClipboard: jest.fn(),
}));
jest.mock('@/services/notification/ForegroundNotification', () => ({}));
jest.mock('native-timer', () => ({}));
jest.mock('@/api/clients/SyncClipboardClient', () => ({ SyncClipboardClient: class {} }));
jest.mock('@/services/ConfigService', () => ({
  configService: {
    getActiveServer: async () => ({ type: 'syncclipboard' }),
    getConfig: async () => ({}),
  },
}));
jest.mock('@/services/ClientFactory', () => ({ getAPIClient: jest.fn() }));
jest.mock('@/services/history/HistoryService', () => ({
  historyService: {
    getItem: jest.fn(),
    addItem: jest.fn(),
    addRemoteContent: jest.fn().mockResolvedValue({}),
  },
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'unique' }));
jest.mock('@/utils/fileStorage', () => ({
  ...jest.requireActual('@/utils/fileStorage'),
  prepareTempFilePath: (name: string) => 'file:///temp/' + name,
}));
const mockDelete = jest.fn();
jest.mock('@/utils/fileActions', () => ({
  getExistingFile: (uri: string) => ({ delete: () => mockDelete(uri) }),
}));
jest.mock('native-util', () => ({ nativeCalculateFileHash: jest.fn() }));

const profile: ProfileDto = {
  type: 'File',
  text: 'data',
  dataName: 'data.pdf',
  hasData: true,
  hash: 'B'.repeat(64),
};
const fileHash = 'A'.repeat(64);

beforeEach(() => {
  jest.clearAllMocks();
  const downloadFile = jest.fn(async (_name: string, dest: string) => dest);
  jest
    .mocked(getAPIClient)
    .mockResolvedValue({ downloadFile } as unknown as Awaited<ReturnType<typeof getAPIClient>>);
  jest.mocked(nativeCalculateFileHash).mockResolvedValue(fileHash);
});

it.each(['File', 'Image', 'Text', 'Group'] as const)(
  '%s 下载只核对传输文件的字节',
  async (type) => {
    const content = profileDtoToContent({
      ...profile,
      type,
      transferDataHash: fileHash.toLowerCase(),
    });
    const result = await downloadForStorage(content);
    expect(result.profileHash).toBe(profile.hash);
    expect(mockDelete).not.toHaveBeenCalled();
    expect(nativeCalculateFileHash).toHaveBeenCalledTimes(1);
    expect(historyService.addItem).toHaveBeenCalledTimes(1);
  }
);

it('传输哈希不符时抛错，文件不入库', async () => {
  const content = profileDtoToContent({
    ...profile,
    hash: fileHash,
    transferDataHash: 'C'.repeat(64),
  });
  await expect(downloadForStorage(content)).rejects.toThrow(/hash/i);
  expect(historyService.addItem).not.toHaveBeenCalled();
  expect(mockDelete).toHaveBeenCalledWith('file:///temp/unique.pdf');
});

it('缺少传输哈希时跳过校验', async () => {
  await downloadForStorage(profileDtoToContent(profile));
  expect(nativeCalculateFileHash).not.toHaveBeenCalled();
  expect(historyService.addItem).toHaveBeenCalledTimes(1);
});

it('刷新和推送按传输哈希通知订阅者，不直接写入卡片', async () => {
  const group = {
    type: 'Group' as const,
    hash: 'GROUP',
    text: 'files',
    hasData: true,
    size: 3,
    dataName: 'files.zip',
  };
  const old = profileDtoToContent({ ...group, transferDataHash: 'OLD' });
  const subscribe = jest.fn<
    () => void,
    Parameters<SyncClipboardClient['subscribeRemoteClipboardChanged']>
  >(() => () => {});
  const client = Object.assign(new SyncClipboardClient({ baseURL: 'https://example.test' }), {
    ...(await getAPIClient()),
    subscribeRemoteClipboardChanged: subscribe,
    connectSignalR: jest.fn(),
    getClipboard: jest.fn().mockResolvedValue({ ...group, transferDataHash: fileHash }),
  });
  jest.mocked(getAPIClient).mockResolvedValue(client);
  clipboardSyncState.setRemoteContent(old);
  client.getClipboard.mockResolvedValueOnce({ ...group, transferDataHash: 'OLD' });
  await remoteClipboardMonitor.fetchLatest();
  const changed = jest.fn();
  remoteClipboardMonitor.addCallback(changed);
  try {
    await remoteClipboardMonitor.connect();
    expect(clipboardSyncState.getState().remoteContent).toBe(old);
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ transferDataHash: fileHash }));
    const [push] = subscribe.mock.calls[0];
    push({ ...group, transferDataHash: fileHash.toLowerCase() });
    expect(changed).toHaveBeenCalledTimes(1);
    clipboardSyncState.setSyncError({ title: '上次刷新失败' });
    const latest = { ...group, dataName: 'new.zip', transferDataHash: 'NEW' };
    const previous = { ...group, transferDataHash: fileHash };
    // 刷新和推送都可能迟到，最终以重叠之后的服务端快照为准。
    for (const [event, response] of [
      [latest, previous],
      [previous, latest],
    ]) {
      client.getClipboard
        .mockImplementationOnce(async () => {
          push(event);
          return response;
        })
        .mockResolvedValueOnce(latest);
      await remoteClipboardMonitor.refresh();
      expect(clipboardSyncState.getState().syncError).toBeNull();
      expect(changed).toHaveBeenLastCalledWith(
        expect.objectContaining({ fileName: 'new.zip', transferDataHash: 'NEW' })
      );
    }
    expect(client.getClipboard).toHaveBeenCalledTimes(6);

    // 补查期间仍在变化时保留推送，不继续循环请求。
    client.getClipboard.mockImplementation(async () => {
      push(latest);
      return previous;
    });
    await remoteClipboardMonitor.refresh();
    expect(client.getClipboard).toHaveBeenCalledTimes(8);
    expect(changed).toHaveBeenCalledTimes(4);
    remoteClipboardMonitor.removeCallback(changed);
    push(previous);
    remoteClipboardMonitor.addCallback(changed);
    client.getClipboard.mockResolvedValue(previous);
    await remoteClipboardMonitor.refresh();
    expect(changed).toHaveBeenCalledTimes(5);
    expect(changed).toHaveBeenLastCalledWith(
      expect.objectContaining({ transferDataHash: fileHash })
    );
    expect(clipboardSyncState.getState().remoteContent).toBe(old);
  } finally {
    remoteClipboardMonitor.removeCallback(changed);
    remoteClipboardMonitor.detachClient();
    clipboardSyncState.setRemoteContent(null);
  }
});

it('处理同一文件组的新 ZIP 时只更新未下载卡片，保留本地文件且不重复自动同步', async () => {
  const handler = new ClipboardChangedHandler();
  const old = profileDtoToContent({ ...profile, type: 'Group', size: 3, transferDataHash: 'OLD' });
  const updated = { ...old, text: 'new preview', fileName: 'new.zip', transferDataHash: fileHash };
  handler.setLastRemoteProfileHash(old.profileHash!);
  clipboardSyncState.setRemoteContent(old);
  try {
    expect(isSameDownload(old, updated)).toBe(false);
    await handler.processRemoteClipboardContent(updated);
    const current = clipboardSyncState.getState().remoteContent!;
    expect(current).toEqual(updated);
    const downloaded = await downloadForStorage(current);
    clipboardSyncState.setRemoteContent(downloaded);
    await handler.processRemoteClipboardContent({ ...updated, transferDataHash: 'OTHER' });
    expect(clipboardSyncState.getState().remoteContent?.fileUri).toBe(downloaded.fileUri);
    clipboardSyncState.updateRemoteContentFileUri(undefined);
    expect(clipboardSyncState.getState().remoteContent?.transferDataHash).toBe('OTHER');
    expect(historyService.addRemoteContent).not.toHaveBeenCalled();
  } finally {
    clipboardSyncState.setRemoteContent(null);
  }
});

it('重新打包时接续未完成的自动同步，完成后不重复下载', async () => {
  const handler = new ClipboardChangedHandler();
  const old = profileDtoToContent({ ...profile, type: 'Group', size: 3, transferDataHash: 'OLD' });
  const updated = { ...old, transferDataHash: fileHash };
  const download = jest.mocked(downloadRemoteClipboard);
  download.mockImplementationOnce(
    (_content, _progress, signal) =>
      new Promise((resolve) => signal!.addEventListener('abort', () => resolve(null)))
  );
  const result = { ...updated, fileUri: 'file:///new.zip' };
  const latest = { ...updated, fileName: 'latest.zip', transferDataHash: 'LATEST' };
  download.mockImplementationOnce(async () => {
    // 下载服务先发布文件，再返回结果；期间可能收到新的打包信息。
    clipboardSyncState.setRemoteContent(result);
    await handler.processRemoteClipboardContent(old);
    await handler.processRemoteClipboardContent(updated);
    expect(clipboardSyncState.getState().remoteContent).toEqual(result);
    await handler.processRemoteClipboardContent(latest);
    return result;
  });
  try {
    const first = handler.processRemoteClipboardContent(old);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(download).toHaveBeenCalledTimes(1);
    await handler.processRemoteClipboardContent(updated);
    await first;
    expect(clipboardSyncState.getState().remoteContent).toEqual({
      ...latest,
      fileUri: result.fileUri,
    });
    await handler.processRemoteClipboardContent(old);
    expect(download).toHaveBeenCalledTimes(2);
  } finally {
    handler.resetLastRemoteProfileHash();
    clipboardSyncState.setRemoteContent(null);
  }
});

it.each(['File', 'Text'] as const)(
  '恢复订阅后不因本机补算的内容哈希重复下载旧 %s 附件',
  async (type) => {
    const handler = new ClipboardChangedHandler();
    const remote = profileDtoToContent({
      ...profile,
      type,
      hash: undefined,
      size: 3,
      transferDataHash: fileHash,
    });
    const local = { ...remote, profileHash: 'LOCAL', fileUri: 'file:///data.pdf' };
    const download = jest.mocked(downloadRemoteClipboard);
    const preview = { ...remote, text: 'pending preview' };
    expect(isSameDownload(remote, preview)).toBe(type === 'File');
    download.mockImplementationOnce(async () => {
      if (type === 'File') {
        await handler.processRemoteClipboardContent(preview);
      }
      return local;
    });
    await handler.processRemoteClipboardContent(remote);
    if (type === 'File') {
      expect(clipboardSyncState.getState().remoteContent?.text).toBe(preview.text);
    }
    download.mockClear();
    try {
      await handler.processRemoteClipboardContent(remote);
      expect(clipboardSyncState.getState().remoteContent).toEqual(local);
      await handler.processRemoteClipboardContent({ ...remote, text: 'updated preview' });
      expect(clipboardSyncState.getState().remoteContent).toEqual({
        ...local,
        text: 'updated preview',
      });
      clipboardSyncState.updateRemoteContentFileUri(undefined);
      await handler.processRemoteClipboardContent({ ...remote, text: 'updated preview' });
      expect(clipboardSyncState.getState().remoteContent?.profileHash).toBe('LOCAL');
      expect(download).not.toHaveBeenCalled();
      // 同预览的不同旧附件连续到达，只处理最后一次。
      clipboardSyncState.setRemoteContent(local);
      download.mockResolvedValueOnce(local);
      const replacement = handler.processRemoteClipboardContent({
        ...remote,
        transferDataHash: 'OTHER',
      });
      await handler.processRemoteClipboardContent(remote);
      await replacement;
      expect(download).toHaveBeenLastCalledWith(remote, undefined, expect.any(AbortSignal));
    } finally {
      clipboardSyncState.setRemoteContent(null);
    }
  }
);
