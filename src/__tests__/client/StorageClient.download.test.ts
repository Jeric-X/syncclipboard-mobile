import { nativeCalculateFileHash } from 'native-util';
import { getAPIClient } from '@/services/ClientFactory';
import { downloadForStorage } from '@/services/client/StorageClient';
import { historyService } from '@/services/history/HistoryService';
import { profileDtoToContent } from '@/utils/clipboard/convert';
import type { ProfileDto } from '@/types/api';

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
