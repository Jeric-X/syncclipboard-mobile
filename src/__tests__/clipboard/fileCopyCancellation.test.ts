import { createContentFromFile } from '@/utils/clipboard/clipboardContentUtils';
import { calculateFileHashes } from '@/utils/hash';

jest.mock('@/services/clipboard/LocalClipboard', () => ({}));
jest.mock('@/utils/fileActions', () => ({}));
jest.mock('@/utils/fileStorage', () => ({
  prepareTempFilePath: (name: string) => 'file:///tmp/' + name,
}));
jest.mock('@/utils/hash', () => ({
  calculateFileHashes: jest.fn().mockResolvedValue({ fileHash: 'bytes', profileHash: 'profile' }),
}));
jest.mock('native-util', () => jest.requireActual('../../../modules/native-util/src'));
jest.mock('expo-modules-core', () => ({
  requireNativeModule: () => ({
    startCopyFile: (...args: unknown[]) => mockStartCopy(...args),
    waitForJob: (id: string) => mockWait(id),
    cancelJob: (id: string) => mockCancel(id),
    copyFile: () => Promise.resolve(),
  }),
}));

const mockStartCopy = jest.fn();
const mockWait = jest.fn();
const mockCancel = jest.fn();
const prepare = (signal: AbortSignal) =>
  createContentFromFile('file:///picked/item.pdf', 'item.pdf', null, 12, { signal });

beforeEach(() => jest.clearAllMocks());

it('skips native copying and hashing when already cancelled', async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(prepare(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(mockStartCopy).not.toHaveBeenCalled();
  expect(calculateFileHashes).not.toHaveBeenCalled();
});

it('cancels the running copy before hashing and allows a fresh retry', async () => {
  const controller = new AbortController();
  mockStartCopy.mockReturnValueOnce('first').mockReturnValueOnce('retry');
  mockWait.mockImplementationOnce(
    () =>
      new Promise<void>((_, reject) => {
        mockCancel.mockImplementationOnce(async () => {
          reject(Object.assign(new Error('Operation was cancelled'), { code: 'CANCELLED' }));
        });
      })
  );
  const pending = prepare(controller.signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(mockCancel).toHaveBeenCalledWith('first');
  expect(calculateFileHashes).not.toHaveBeenCalled();

  await expect(prepare(new AbortController().signal)).resolves.toMatchObject({
    profileHash: 'profile',
  });
  expect(mockWait).toHaveBeenCalledWith('retry');
});
