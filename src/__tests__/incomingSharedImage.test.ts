import { File } from 'expo-file-system';
import Storage from 'expo-sqlite/kv-store';
import { getIosFileIdentity, nativeCopyFile } from 'native-util';
import { createContentFromFile } from '../utils/clipboard/clipboardContentUtils';
import { takeSharedImage } from '../screens/incomingSharedImage';

jest.mock('expo-sqlite/kv-store', () => ({ getItemSync: jest.fn(), setItemSync: jest.fn() }));
jest.mock('native-util', () => ({ nativeCopyFile: jest.fn(), getIosFileIdentity: jest.fn() }));
jest.mock('../utils/fileActions', () => ({}));
jest.mock('../utils/hash', () => ({
  calculateFileHash: jest.fn(async () => 'imageHash'),
  calculateFileProfileHash: jest.fn(async () => 'profileHash'),
}));
jest.mock('../utils/fileStorage', () => ({
  CLIPBOARD_TEMP_DIR: 'file:///cache/temp_files',
  prepareTempFilePath: (name: string) => 'file:///cache/temp_files/' + name,
}));

const uri = 'file:///group/photo.png';
const workUri = 'file:///cache/temp_files/photo.png';
const removeFile = jest.fn();
beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(File).mockImplementation(
    (...parts) =>
      ({
        uri: parts.join('/'),
        size: 42,
        delete: () => removeFile(parts.join('/')),
      }) as unknown as File
  );
});

it('接收时仅传递源文件，统一复制入口按原名写入缓存并确认消费', async () => {
  jest
    .mocked(getIosFileIdentity)
    .mockImplementation((path) => (path === uri ? 'source1' : 'work1'));
  const share = takeSharedImage(uri, 'image/png')!;
  expect(share.data.uri).toBe(uri);
  expect(nativeCopyFile).not.toHaveBeenCalled();
  const content = await createContentFromFile(
    share.data.uri,
    share.data.fileName,
    share.data.mimeType,
    undefined,
    { onCopied: share.onCopied }
  );
  expect(nativeCopyFile).toHaveBeenCalledWith(uri, workUri);
  expect(content).toMatchObject({
    fileName: 'photo.png',
    fileUri: workUri,
    profileHash: 'profileHash',
  });
  expect(takeSharedImage(uri, 'image/png')).toBeUndefined();
  share.dispose();
  expect(removeFile).toHaveBeenCalledWith(workUri);
});

it('同名的新副本替换旧文件后，退出旧分享不会删除新副本', () => {
  let generation = 1;
  jest.mocked(getIosFileIdentity).mockImplementation((path) => `${path}:${generation}`);
  const first = takeSharedImage(uri, 'image/png')!;
  first.onCopied();
  generation++;
  const second = takeSharedImage(uri, 'image/png')!;
  second.onCopied();
  first.dispose();
  expect(removeFile).not.toHaveBeenCalled();
  second.dispose();
  expect(removeFile).toHaveBeenCalledWith(workUri);
});

it('分享关闭后才返回的复制回调不会认领或删除同名文件', () => {
  jest.mocked(getIosFileIdentity).mockReturnValue('late-copy');
  const share = takeSharedImage(uri, 'image/png')!;
  share.dispose();
  jest
    .mocked(getIosFileIdentity)
    .mockImplementation((path) => (path === uri ? 'late-copy' : 'new-work'));
  share.onCopied();
  expect(getIosFileIdentity).not.toHaveBeenCalledWith(workUri);
  expect(removeFile).not.toHaveBeenCalled();
  expect(Storage.setItemSync).not.toHaveBeenCalled();
});

it('取消只消费当前文件，即使持久化失败，同名新分享仍可接收', () => {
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
