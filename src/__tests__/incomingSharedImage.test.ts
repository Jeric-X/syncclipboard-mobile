import { File } from 'expo-file-system';
import Storage from 'expo-sqlite/kv-store';
import { nativeCopyFile, getIosFileIdentity } from 'native-util';
import { calculateFileHash, calculateFileProfileHash } from '../utils/hash';
import { takeSharedImage } from '../screens/incomingSharedImage';

jest.mock('expo-sqlite/kv-store', () => ({ getItemSync: jest.fn(), setItemSync: jest.fn() }));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'test-uuid' }));
jest.mock('native-util', () => ({ nativeCopyFile: jest.fn(), getIosFileIdentity: jest.fn() }));
jest.mock('../utils/fileActions', () => ({}));
jest.mock('../utils/hash', () => ({
  calculateFileHash: jest.fn(),
  calculateFileProfileHash: jest.fn(),
}));
jest.mock('../utils/fileStorage', () => ({
  CLIPBOARD_TEMP_DIR: 'file:///cache/temp_files',
  prepareTempFilePath: (name: string) => 'file:///cache/temp_files/' + name,
}));

it('接收时只传源 URI；接收页首次构造内容才复制和计算哈希，重试复用同一结果', async () => {
  const uri = 'file:///group/photo.png';
  const workUri = 'file:///cache/temp_files/share-test-uuid.png';
  const removed: string[] = [];
  jest.mocked(File).mockImplementation(
    (...parts) =>
      ({
        uri: parts.join('/'),
        size: 42,
        exists: true,
        extension: '.png',
        delete: () => removed.push(parts.join('/')),
      }) as unknown as File
  );
  jest.mocked(getIosFileIdentity).mockReturnValue('inode1');
  jest.mocked(nativeCopyFile).mockResolvedValue();
  jest.mocked(calculateFileHash).mockResolvedValue('imageHash');
  jest.mocked(calculateFileProfileHash).mockResolvedValue('profileHash');
  const share = takeSharedImage(uri, 'image/png')!;
  expect(share.data.uri).toBe(uri);
  expect(nativeCopyFile).not.toHaveBeenCalled();
  const signal = new AbortController().signal;
  const first = await share.getContent(signal);
  expect(await share.getContent(signal)).toBe(first);
  expect(nativeCopyFile).toHaveBeenCalledTimes(1);
  expect(nativeCopyFile).toHaveBeenCalledWith(uri, workUri);
  expect(calculateFileProfileHash).toHaveBeenCalledTimes(1);
  expect(calculateFileHash).toHaveBeenCalledTimes(1);
  expect(first).toMatchObject({
    fileName: 'photo.png',
    fileUri: workUri,
    profileHash: 'profileHash',
  });
  expect(takeSharedImage(uri, 'image/png')).toBeUndefined();
  share.dispose();
  await Promise.resolve();
  expect(removed).toEqual([workUri]);
});

it('哈希失败后从同一个工作文件重算，即使原始路径已被下一张图片复用', async () => {
  jest.clearAllMocks();
  jest.mocked(File).mockImplementation(
    (...parts) =>
      ({
        uri: parts.join('/'),
        size: 42,
        exists: true,
        extension: '.png',
        delete: jest.fn(),
      }) as unknown as File
  );
  const uri = 'file:///group/one.png';
  jest.mocked(getIosFileIdentity).mockReturnValue('hash-retry');
  jest
    .mocked(calculateFileProfileHash)
    .mockRejectedValueOnce(new Error('read failed'))
    .mockResolvedValue('profile');
  const image = takeSharedImage(uri, 'image/png')!;
  const signal = new AbortController().signal;
  await expect(image.getContent(signal)).rejects.toThrow('read failed');
  jest.mocked(getIosFileIdentity).mockReturnValue('another');
  await expect(image.getContent(signal)).resolves.toMatchObject({ fileName: 'one.png' });
  expect(nativeCopyFile).toHaveBeenCalledTimes(1);
});

it('取消只消费当前文件；持久化失败也能关闭，同名新文件仍可接收', () => {
  const uri = 'file:///group/cancel.png';
  jest.mocked(getIosFileIdentity).mockReturnValue('cancelled');
  const share = takeSharedImage(uri, 'image/png')!;
  jest.mocked(Storage.setItemSync).mockImplementationOnce(() => {
    throw new Error('disk full');
  });
  expect(() => share.acknowledge()).not.toThrow();
  share.dispose();
  expect(takeSharedImage(uri, 'image/png')).toBeUndefined();
  jest.mocked(getIosFileIdentity).mockReturnValue('next');
  expect(takeSharedImage(uri, 'image/png')).toBeDefined();
});
