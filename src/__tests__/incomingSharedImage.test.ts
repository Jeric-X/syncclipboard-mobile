import { randomUUID } from 'expo-crypto';
import { File } from 'expo-file-system';
import { getIosFileIdentity, nativeCopyFile } from 'native-util';
import { takeSharedImage } from '../screens/incomingSharedImage';

jest.mock('expo-crypto', () => ({ randomUUID: jest.fn() }));
jest.mock('native-util', () => ({ getIosFileIdentity: jest.fn(), nativeCopyFile: jest.fn() }));
jest.mock('../utils/fileStorage', () => ({
  prepareTempFilePath: (name: string) => 'file:///cache/temp_files/' + name,
}));

it('同名分享各复制一次；重试复用工作文件，退出只删除未发布的副本', async () => {
  const uri = 'file:///group/photo.png';
  const removed: string[] = [];
  jest.mocked(File).mockImplementation(
    (path) =>
      ({
        uri: path,
        exists: true,
        modificationTime: 10,
        extension: '.png',
        delete: () => removed.push(String(path)),
      }) as unknown as File
  );
  jest.mocked(randomUUID).mockReturnValueOnce('first').mockReturnValueOnce('second');
  jest.mocked(nativeCopyFile).mockResolvedValue(undefined);
  jest.mocked(getIosFileIdentity).mockReturnValue('inode1');
  const first = takeSharedImage(uri, 'image/png');
  jest.mocked(getIosFileIdentity).mockReturnValue('inode2');
  expect(first.matchesSource(uri)).toBe(false);
  const second = takeSharedImage(uri, 'image/png');
  await Promise.all([first.prepare(), first.prepare(), second.prepare()]);
  await second.prepare();
  expect(jest.mocked(nativeCopyFile).mock.calls).toEqual([
    [uri, first.data.uri],
    [uri, second.data.uri],
  ]);
  expect(first.data.uri).not.toBe(second.data.uri);
  expect(second.data.fileName).toBe('photo.png');
  second.markUploaded();
  first.dispose();
  second.dispose();
  await Promise.resolve();
  expect(removed).toEqual([first.data.uri]);
});
