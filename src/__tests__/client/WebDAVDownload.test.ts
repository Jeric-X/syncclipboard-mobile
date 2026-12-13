import { createHash } from 'node:crypto';
import { Directory, File } from 'expo-file-system';
import { nativeCalculateFileHash, nativeCalculateTextHash, nativeUnzipFile } from 'native-util';
import { WebDAVClient } from '@/api/clients/WebDAVClient';
import { getAPIClient } from '@/services/ClientFactory';
import { downloadForStorage } from '@/services/client/StorageClient';
import { historyService } from '@/services/history/HistoryService';
import type { ProfileDto } from '@/types/api';
import { profileDtoToContent } from '@/utils/clipboard/convert';

jest.mock('@/services/ClientFactory', () => ({ getAPIClient: jest.fn() }));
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
const profile = digest(name + '|' + bytes);
const client = new WebDAVClient({ baseURL: 'https://example.test/dav' });
const download = jest.spyOn(client, 'downloadFile');
const removeFile = jest.fn();
const removeDirectory = jest.fn();
const entries = jest.fn();

function receive(overrides: Partial<ProfileDto>, signal?: AbortSignal) {
  const content = profileDtoToContent({
    type: 'File',
    dataName: name,
    hasData: true,
    size: 3,
    text: name,
    hash: profile,
    ...overrides,
  });
  return downloadForStorage(content, undefined, signal);
}

beforeEach(() => {
  jest.clearAllMocks();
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
  jest.mocked(Directory).mockImplementation(
    () =>
      ({
        uri: 'file:///temporary',
        exists: true,
        create: jest.fn(),
        list: entries,
        delete: removeDirectory,
      }) as unknown as Directory
  );
});

it('同名等长文件被替换时拒绝写入旧历史，旧版未提供传输哈希也能重试', async () => {
  jest.mocked(nativeCalculateFileHash).mockResolvedValueOnce(digest('XYZ'));
  await expect(receive({})).rejects.toThrow(/hash/i);
  expect(removeFile).toHaveBeenCalledTimes(1);
  expect(historyService.addItem).not.toHaveBeenCalled();
  await expect(receive({})).resolves.toMatchObject({ profileHash: profile, fileName: name });
  expect(download).toHaveBeenCalledTimes(2);
  expect(download.mock.calls[0][0]).toBe(name);
  expect(download.mock.calls[0][1]).not.toBe(download.mock.calls[1][1]);
  expect(historyService.addItem).toHaveBeenCalledTimes(1);
});

it.each(['bad', '', digest('XYZ')])(
  '协议哈希正确也拒绝错误的传输哈希 %s',
  async (transferDataHash) => {
    await expect(receive({ transferDataHash })).rejects.toThrow(/hash/i);
    expect(historyService.addItem).not.toHaveBeenCalled();
  }
);

it('字节校验通过仍需校验原名', async () => {
  await expect(receive({ dataName: '乙.pdf', transferDataHash: bytes })).rejects.toThrow(/hash/i);
  expect(historyService.addItem).not.toHaveBeenCalled();
});

it('图片只读一次，接受小写摘要并保留两种身份', async () => {
  const hash = digest('甲.png|' + bytes);
  await expect(
    receive({
      type: 'Image',
      dataName: '甲.png',
      hash: hash.toLowerCase(),
      transferDataHash: bytes.toLowerCase(),
    })
  ).resolves.toMatchObject({ profileHash: hash, localClipboardHash: bytes });
  expect(nativeCalculateFileHash).toHaveBeenCalledTimes(1);
});

it('长文本按全文字节校验和补算，忽略预览和文件名', async () => {
  const text = { type: 'Text', dataName: 'Text_1.txt', text: '预览' } as const;
  await expect(receive({ ...text, hash: profile })).rejects.toThrow(/hash/i);
  await expect(receive({ ...text, hash: undefined })).resolves.toMatchObject({
    profileHash: bytes,
  });
  await expect(receive({ ...text, hash: bytes })).resolves.toMatchObject({ profileHash: bytes });
});

it('文件组先验 ZIP，再验解包的中文路径、空目录和文件内容，始终清理解包目录', async () => {
  const group = { type: 'Group', dataName: 'File_1.zip', transferDataHash: digest('ZIP') } as const;
  jest
    .mocked(nativeCalculateFileHash)
    .mockImplementation(async (uri) => (uri === 'file:///entry' ? bytes : digest('ZIP')));
  const hash = digest('D|目录/\0F|目录/甲.txt|3|' + bytes + '\0D|空/\0');
  const folder = (name: string, children: unknown[]) =>
    Object.assign(Object.create(Directory.prototype), {
      name,
      list: () => children,
    });
  entries.mockReturnValue([
    folder('空', []),
    folder('目录', [{ name: '甲.txt', size: 3, uri: 'file:///entry' }]),
  ]);
  await expect(receive({ ...group, hash, transferDataHash: digest('wrong') })).rejects.toThrow(
    /hash/i
  );
  expect(nativeUnzipFile).not.toHaveBeenCalled();
  await expect(receive({ ...group, hash: bytes })).rejects.toThrow(/hash/i);
  expect(historyService.addItem).not.toHaveBeenCalled();
  await expect(receive({ ...group, hash })).resolves.toMatchObject({ profileHash: hash });
  await expect(receive({ ...group, hash: undefined })).resolves.toMatchObject({
    profileHash: hash,
  });
  expect(removeDirectory).toHaveBeenCalledTimes(3);
});

it('解包失败时清理临时目录及 ZIP，不写入历史', async () => {
  jest.mocked(nativeUnzipFile).mockRejectedValueOnce(new Error('Invalid ZIP'));
  await expect(receive({ type: 'Group', dataName: 'bad.zip' })).rejects.toThrow('Invalid ZIP');
  expect(removeDirectory).toHaveBeenCalledTimes(1);
  expect(removeFile).toHaveBeenCalledTimes(1);
  expect(historyService.addItem).not.toHaveBeenCalled();
});

it('校验被取消时不写入历史', async () => {
  const controller = new AbortController();
  jest.mocked(nativeCalculateFileHash).mockImplementationOnce(async () => {
    controller.abort();
    return bytes;
  });
  await expect(receive({ type: 'Text', hash: bytes }, controller.signal)).resolves.toMatchObject({
    profileHash: bytes,
  });
  expect(historyService.addItem).not.toHaveBeenCalled();
  expect(removeFile).toHaveBeenCalledTimes(1);
});

it('无哈希附件补算后命中已有历史，仅删除本次多余的下载副本', async () => {
  const fileUri = 'file:///history/old.pdf';
  jest
    .mocked(historyService.addItem)
    .mockImplementationOnce(async (item) => ({ ...item, fileUri }));
  await expect(receive({ hash: undefined })).resolves.toMatchObject({ fileUri });
  expect(removeFile).toHaveBeenCalledTimes(1);
  expect(removeFile).toHaveBeenCalledWith(download.mock.calls[0][1]);
  expect(removeFile).not.toHaveBeenCalledWith(fileUri);
});
