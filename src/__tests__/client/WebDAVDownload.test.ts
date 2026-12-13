import { createHash } from 'node:crypto';
import { File } from 'expo-file-system';
import { nativeCalculateFileHash, nativeCalculateTextHash, nativeUnzipFile } from 'native-util';
import { WebDAVClient } from '@/api/clients/WebDAVClient';
import { getAPIClient } from '@/services/ClientFactory';
import { downloadForStorage } from '@/services/client/StorageClient';
import { historyService } from '@/services/history/HistoryService';
import { remoteClipboardMonitor } from '@/services/sync/RemoteClipboardMonitor';
import { clipboardSyncState } from '@/services/sync/SyncState';
import { isSameDownload } from '@/services/sync/clipboardTransfer';
import type { ProfileDto } from '@/types/api';

jest.mock('@/services/ClientFactory', () => ({ getAPIClient: jest.fn() }));
jest.mock('@/services/ConfigService', () => ({ configService: {} }));
jest.mock('native-timer', () => ({}));
jest.mock('@/services/history/HistoryService', () => ({
  historyService: { getItem: jest.fn(), addItem: jest.fn() },
}));
jest.mock('expo-crypto', () => ({ randomUUID: jest.requireActual('node:crypto').randomUUID }));
jest.mock('native-util', () => ({
  nativeCalculateFileHash: jest.fn(),
  nativeCalculateTextHash: jest.fn(),
  nativeUnzipFile: jest.fn(),
}));

function digest(text: string) {
  return createHash('sha256').update(text).digest('hex').toUpperCase();
}

const name = '报告 甲.pdf';
const bytes = digest('ABC');
const profile = digest('unrelated content');
const client = new WebDAVClient({ baseURL: 'https://example.test/dav' });
const getClipboard = jest.spyOn(client, 'getClipboard');
const download = jest.spyOn(client, 'downloadFile');
const removeFile = jest.fn();

async function fetchContent(overrides: Partial<ProfileDto>) {
  getClipboard.mockResolvedValueOnce({
    type: 'File',
    dataName: name,
    hasData: true,
    size: 3,
    text: name,
    hash: profile,
    ...overrides,
  });
  return remoteClipboardMonitor.fetchLatest();
}

async function receive(overrides: Partial<ProfileDto>, signal?: AbortSignal) {
  return downloadForStorage(await fetchContent(overrides), undefined, signal);
}

beforeEach(() => {
  jest.clearAllMocks();
  remoteClipboardMonitor.setLastContentHash(null);
  clipboardSyncState.setRemoteContent(null);
  jest.mocked(getAPIClient).mockResolvedValue(client);
  jest.mocked(historyService.getItem).mockResolvedValue(null);
  download.mockImplementation(async (_name, destination) => destination);
  jest.mocked(nativeCalculateFileHash).mockReset().mockResolvedValue(bytes);
  jest.mocked(nativeCalculateTextHash).mockImplementation(async (text) => ({
    hash: digest(text),
    byteLength: Buffer.byteLength(text),
  }));
  jest.mocked(File).mockImplementation(
    (base, ...parts) =>
      ({
        uri: [typeof base === 'string' ? base : base.uri, ...parts].join('/'),
        exists: true,
        delete(this: File) {
          removeFile(this.uri);
        },
      }) as unknown as File
  );
});

it.each(['File', 'Image', 'Text', 'Group'] as const)(
  '%s 只校验传输字节，保留原有内容标识',
  async (type) => {
    const result = await receive({ type, transferDataHash: bytes.toLowerCase() });
    expect(result.profileHash).toBe(profile);
    if (type === 'Image') {
      expect(result.localClipboardHash).toBe(bytes);
    }
    expect(nativeCalculateFileHash).toHaveBeenCalledTimes(1);
    expect(nativeCalculateTextHash).not.toHaveBeenCalled();
    expect(nativeUnzipFile).not.toHaveBeenCalled();
    expect(historyService.addItem).toHaveBeenCalledTimes(1);
  }
);

it.each(['File', 'Text', 'Group'] as const)('%s 未声明传输哈希时不读取附件做校验', async (type) => {
  await expect(receive({ type })).resolves.toMatchObject({ profileHash: profile });
  expect(nativeCalculateFileHash).not.toHaveBeenCalled();
  expect(nativeUnzipFile).not.toHaveBeenCalled();
});

it('同名等长文件被替换时拒绝写入旧历史，清理副本后能重试', async () => {
  jest.mocked(nativeCalculateFileHash).mockResolvedValueOnce(digest('XYZ'));
  await expect(receive({ transferDataHash: bytes })).rejects.toThrow(/hash/i);
  expect(removeFile).toHaveBeenCalledWith(download.mock.calls[0][1]);
  expect(historyService.addItem).not.toHaveBeenCalled();
  await expect(receive({ transferDataHash: bytes })).resolves.toMatchObject({
    profileHash: profile,
    fileName: name,
  });
  expect(download.mock.calls[0][1]).not.toBe(download.mock.calls[1][1]);
  expect(historyService.addItem).toHaveBeenCalledTimes(1);
});

it.each(['bad', '', digest('XYZ')])('错误的传输哈希 %s 不得入库', async (transferDataHash) => {
  await expect(receive({ type: 'Group', transferDataHash })).rejects.toThrow(/hash/i);
  expect(historyService.addItem).not.toHaveBeenCalled();
});

it('同一文件组重新打包后，未下载的卡片使用新摘要，不与旧下载合并', async () => {
  const group = { type: 'Group', dataName: 'File_1.zip' } as const;
  const original = await fetchContent({ ...group, transferDataHash: digest('old zip') });
  clipboardSyncState.setRemoteContent(original);
  const newer = await fetchContent({ ...group, transferDataHash: bytes });
  expect(isSameDownload(original, newer)).toBe(false);
  expect(clipboardSyncState.getState().remoteContent?.transferDataHash).toBe(bytes);
  const legacy = await fetchContent(group);
  expect(isSameDownload(newer, legacy)).toBe(false);
  expect(clipboardSyncState.getState().remoteContent?.transferDataHash).toBeUndefined();
});

it('校验被取消时不写入历史', async () => {
  const controller = new AbortController();
  jest.mocked(nativeCalculateFileHash).mockImplementationOnce(async () => {
    controller.abort();
    return bytes;
  });
  await expect(
    receive({ type: 'Text', transferDataHash: bytes }, controller.signal)
  ).resolves.toMatchObject({ profileHash: profile });
  expect(historyService.addItem).not.toHaveBeenCalled();
  expect(removeFile).toHaveBeenCalledTimes(1);
});

it('无内容哈希时补算历史标识，命中已有历史只删除本次多余的下载副本', async () => {
  const fileUri = 'file:///history/old.pdf';
  jest
    .mocked(historyService.addItem)
    .mockImplementationOnce(async (item) => ({ ...item, fileUri }));
  await expect(receive({ hash: undefined, transferDataHash: bytes })).resolves.toMatchObject({
    fileUri,
  });
  expect(removeFile).toHaveBeenCalledTimes(1);
  expect(removeFile).toHaveBeenCalledWith(download.mock.calls[0][1]);
  expect(removeFile).not.toHaveBeenCalledWith(fileUri);
});

it('先让自动下载回调看到旧卡片，再替换 ZIP 的传输信息', async () => {
  const original = await fetchContent({ type: 'Group', transferDataHash: digest('old zip') });
  clipboardSyncState.setRemoteContent(original);
  const listener = jest.fn(() => clipboardSyncState.getState().remoteContent);
  remoteClipboardMonitor.addCallback(listener);
  try {
    const next = await fetchContent({ type: 'Group', transferDataHash: bytes });
    expect(listener).toHaveReturnedWith(original);
    expect(clipboardSyncState.getState().remoteContent).toEqual(next);
  } finally {
    remoteClipboardMonitor.removeCallback(listener);
  }
});

it('恢复连接后同一记录也要更新未下载卡片上的传输摘要', async () => {
  const original = await fetchContent({ type: 'Group', transferDataHash: digest('old zip') });
  clipboardSyncState.setRemoteContent(original);
  remoteClipboardMonitor.detachClient();
  const next = await fetchContent({ type: 'Group', transferDataHash: bytes });
  expect(clipboardSyncState.getState().remoteContent).toEqual(next);
});

it('缺少传输摘要时也隔离同名下载，取消后不写入历史', async () => {
  const controller = new AbortController();
  download.mockImplementationOnce(async (_name, uri) => {
    controller.abort();
    return uri;
  });
  await receive({}, controller.signal);
  expect(historyService.addItem).not.toHaveBeenCalled();
  expect(download.mock.calls[0][1]).not.toContain(name);
  expect(removeFile).toHaveBeenCalledWith(download.mock.calls[0][1]);
});

it('缺少内容标识的长文本按全文生成本地历史标识', async () => {
  await expect(receive({ type: 'Text', hash: undefined })).resolves.toMatchObject({
    profileHash: bytes,
  });
  expect(nativeCalculateFileHash).toHaveBeenCalledTimes(1);
});

it.each(['Image', 'Text'] as const)('已缓存的 %s 补上传输摘要时不再触发自动复制', async (type) => {
  const original = await fetchContent({ type });
  const fileUri = 'file:///history/cached';
  clipboardSyncState.setRemoteContent({ ...original, fileUri });
  const listener = jest.fn();
  remoteClipboardMonitor.addCallback(listener);
  try {
    await fetchContent({ type, transferDataHash: bytes });
    expect(listener).not.toHaveBeenCalled();
    expect(clipboardSyncState.getState().remoteContent).toMatchObject({
      fileUri,
      transferDataHash: bytes,
    });
  } finally {
    remoteClipboardMonitor.removeCallback(listener);
  }
});

it('旧记录没有内容标识时，仅在补写的传输摘要与已下载字节一致时保留缓存', async () => {
  const cached = await receive({ hash: undefined });
  expect(cached.fileUri).toBeDefined();
  clipboardSyncState.setRemoteContent(cached);
  const listener = jest.fn();
  remoteClipboardMonitor.addCallback(listener);
  try {
    await fetchContent({ hash: undefined, transferDataHash: bytes, text: '新预览', size: 30 });
    expect(listener).not.toHaveBeenCalled();
    expect(clipboardSyncState.getState().remoteContent).toMatchObject({
      text: '新预览',
      fileSize: 30,
      profileHash: cached.profileHash,
      fileUri: cached.fileUri,
      transferDataHash: bytes,
    });
    await fetchContent({ hash: undefined, transferDataHash: digest('XYZ') });
    expect(listener).toHaveBeenCalledTimes(1);
  } finally {
    remoteClipboardMonitor.removeCallback(listener);
  }
});
