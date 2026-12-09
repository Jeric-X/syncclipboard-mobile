import { requireNativeModule } from 'expo-modules-core';
import { nativeCalculateFileMD5Base64 } from 'native-util';

jest.unmock('native-util');
jest.mock('expo-modules-core', () => ({
  requireNativeModule: jest.fn(() => ({
    startCalculateFileMD5Base64: jest.fn(() => 'md5-job'),
    waitForJob: jest.fn(),
    cancelJob: jest.fn(),
  })),
}));

const native = jest.mocked(requireNativeModule).mock.results[0].value;
const fileUri = 'file:///attachment.txt';

beforeEach(() => {
  jest.clearAllMocks();
  native.waitForJob.mockResolvedValue('CY9rzUYh03PK3k6DJie09g==');
});

it('skips the native file read when already cancelled', async () => {
  const controller = new AbortController();
  controller.abort();

  await expect(nativeCalculateFileMD5Base64(fileUri, controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(native.startCalculateFileMD5Base64).not.toHaveBeenCalled();
});

it('cancels the running job and allows a fresh request to succeed', async () => {
  const controller = new AbortController();
  native.waitForJob.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        native.cancelJob.mockImplementationOnce(() => reject(new Error('Operation was cancelled')));
      })
  );

  const running = nativeCalculateFileMD5Base64(fileUri, controller.signal);
  controller.abort();
  await expect(running).rejects.toMatchObject({ name: 'AbortError' });
  expect(native.cancelJob).toHaveBeenCalledWith('md5-job');

  await expect(nativeCalculateFileMD5Base64(fileUri)).resolves.toBe('CY9rzUYh03PK3k6DJie09g==');
});
