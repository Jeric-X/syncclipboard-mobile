import { nativeCalculateFileHash } from 'native-util';
import { SyncClipboardClient } from '@/api/clients/SyncClipboardClient';
import { remoteClipboardMonitor } from '@/services/sync/RemoteClipboardMonitor';
import { clipboardSyncState } from '@/services/sync/SyncState';
import { isSameDownload } from '@/services/sync/clipboardTransfer';
import { getAPIClient } from '@/services/ClientFactory';
import { downloadForStorage } from '@/services/client/StorageClient';
import { historyService } from '@/services/history/HistoryService';
import { profileDtoToContent } from '@/utils/clipboard/convert';
import type { ProfileDto } from '@/types/api';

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
  historyService: { getItem: jest.fn(), addItem: jest.fn() },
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

it('同组重新打包后刷新和推送只更新未下载卡片，下载使用新 ZIP 的哈希', async () => {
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
  remoteClipboardMonitor.setLastContentHash(group.hash);
  const changed = jest.fn();
  remoteClipboardMonitor.addCallback(changed);
  try {
    await remoteClipboardMonitor.connect();
    const current = clipboardSyncState.getState().remoteContent!;
    expect(current.transferDataHash).toBe(fileHash);
    expect(isSameDownload(old, current)).toBe(false);
    expect(isSameDownload(current, { ...current, transferDataHash: fileHash.toLowerCase() })).toBe(
      true
    );
    const downloaded = await downloadForStorage(current);
    const [push] = subscribe.mock.calls[0];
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
      expect(clipboardSyncState.getState().remoteContent).toMatchObject({
        fileName: 'new.zip',
        transferDataHash: 'NEW',
      });
    }
    expect(client.getClipboard).toHaveBeenCalledTimes(5);

    // 补查期间仍在变化时保留推送，不继续循环请求。
    client.getClipboard.mockImplementation(async () => {
      push(latest);
      return previous;
    });
    await remoteClipboardMonitor.refresh();
    expect(client.getClipboard).toHaveBeenCalledTimes(7);
    expect(clipboardSyncState.getState().remoteContent?.transferDataHash).toBe('NEW');
    client.getClipboard.mockResolvedValue(previous);
    clipboardSyncState.setRemoteContent(downloaded);
    await remoteClipboardMonitor.refresh();
    push({ ...group, transferDataHash: 'OTHER' });
    expect(clipboardSyncState.getState().remoteContent).toBe(downloaded);
    expect(changed).not.toHaveBeenCalled();

    // 中间收到的文本仍在处理时，不能用滞后的卡片吞掉再次到达的文件组。
    push({ type: 'Text', hash: '', text: 'intermediate', hasData: false, size: 12 });
    push({ ...group, transferDataHash: 'LATEST' });
    expect(changed).toHaveBeenLastCalledWith(
      expect.objectContaining({ transferDataHash: 'LATEST' })
    );
  } finally {
    remoteClipboardMonitor.removeCallback(changed);
    remoteClipboardMonitor.detachClient();
    clipboardSyncState.setRemoteContent(null);
  }
});
