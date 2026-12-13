import { Platform } from 'react-native';
import { Directory } from 'expo-file-system';
import { pickSaveDirectory } from '@/utils/fileActions';

const originalPlatform = Platform.OS;
const pick = jest.fn<Promise<Directory>, []>();
const onCancel = jest.fn();
const folder = { uri: 'file:///destination' } as Directory;
const failure = (code: string) => Object.assign(new Error(code), { code });

beforeEach(() => {
  Platform.OS = 'ios';
  Directory.pickDirectoryAsync = pick.mockReset();
  onCancel.mockClear();
});

afterEach(() => {
  Platform.OS = originalPlatform;
});

function startPicking() {
  let finish!: (directory: Directory) => void;
  let cancel!: () => void;
  pick.mockReturnValueOnce(
    new Promise<Directory>((resolve, reject) => {
      finish = resolve;
      cancel = () => reject(failure('ERR_FILE_PICKING_CANCELLED'));
    })
  );
  const request = pickSaveDirectory(onCancel);
  return { request, finish, cancel };
}

it('lets iOS check a retained picker and retry while the previous promise is pending', async () => {
  const { request, cancel } = startPicking();
  pick.mockImplementationOnce(async () => {
    cancel();
    return folder;
  });
  await expect(pickSaveDirectory(onCancel)).resolves.toBe(folder.uri);
  await expect(request).resolves.toBeNull();
  expect(pick).toHaveBeenCalledTimes(2);
  expect(onCancel).toHaveBeenCalledTimes(1);
});

it('ignores a native duplicate without canceling the first selection', async () => {
  const { request, finish } = startPicking();
  pick.mockRejectedValueOnce(failure('ERR_PICKING_IN_PROGRESS'));
  const duplicate = await pickSaveDirectory(onCancel);
  finish(folder);
  await expect(request).resolves.toBe(folder.uri);
  expect(duplicate).toBeNull();
  expect(pick).toHaveBeenCalledTimes(2);
  expect(onCancel).not.toHaveBeenCalled();
});

it('still reports cancellation and propagates presentation errors', async () => {
  pick.mockRejectedValueOnce(failure('ERR_FILE_PICKING_CANCELLED'));
  await expect(pickSaveDirectory(onCancel)).resolves.toBeNull();
  pick.mockRejectedValueOnce(failure('ERR_PRESENTATION_TIMEOUT'));
  await expect(pickSaveDirectory(onCancel)).rejects.toThrow('ERR_PRESENTATION_TIMEOUT');
  expect(onCancel).toHaveBeenCalledTimes(1);
});

it('keeps Android single-flight until the picker finishes', async () => {
  Platform.OS = 'android';
  const { request, finish } = startPicking();
  await expect(pickSaveDirectory(onCancel)).resolves.toBeNull();
  expect(pick).toHaveBeenCalledTimes(1);
  finish(folder);
  await expect(request).resolves.toBe(folder.uri);
  pick.mockResolvedValueOnce(folder);
  await expect(pickSaveDirectory(onCancel)).resolves.toBe(folder.uri);
  expect(onCancel).not.toHaveBeenCalled();
});
