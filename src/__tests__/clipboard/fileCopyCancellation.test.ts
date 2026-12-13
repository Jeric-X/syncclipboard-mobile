import { nativeCopyFile, nativeCopyFileToDirectory, type CopyProgressEvent } from 'native-util';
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
    startCopyFileToDirectory: () => 'directory',
    addListener: (name: string, listener: (event: CopyProgressEvent) => void) => {
      if (name !== 'onCopyProgress') {
        throw new Error(name);
      }
      mockListeners.add(listener);
      return { remove: () => mockListeners.delete(listener) };
    },
  }),
}));

const mockListeners = new Set<(event: CopyProgressEvent) => void>();
function emitProgress(jobId: string, bytesCopied: number) {
  for (const listener of mockListeners) {
    listener({ jobId, bytesCopied, totalBytes: 10, progress: bytesCopied / 10 });
  }
}

const mockStartCopy = jest.fn();
const mockWait = jest.fn();
const mockCancel = jest.fn().mockResolvedValue(undefined);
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

it('uses the same job API without a signal or progress listener', async () => {
  mockStartCopy.mockReturnValueOnce('local');
  await nativeCopyFile('file:///src', 'file:///dest');
  expect(mockStartCopy).toHaveBeenCalledWith('file:///src', 'file:///dest');
  expect(mockWait).toHaveBeenCalledWith('local');
});

it('routes concurrent file and directory progress by job and removes both listeners', async () => {
  mockStartCopy.mockReturnValueOnce('local');
  const fileProgress = jest.fn();
  const directoryProgress = jest.fn();
  const local = nativeCopyFile('file:///src', 'file:///dest', undefined, fileProgress);
  const directory = nativeCopyFileToDirectory(
    'file:///src',
    'file:///dir',
    'file',
    false,
    undefined,
    directoryProgress
  );
  emitProgress('local', 4);
  emitProgress('directory', 10);
  emitProgress('local', 10);
  await Promise.all([local, directory]);
  expect(fileProgress.mock.calls).toEqual([
    [{ progress: 0.4, bytesTransferred: 4, totalBytes: 10 }],
    [{ progress: 1, bytesTransferred: 10, totalBytes: 10 }],
  ]);
  expect(directoryProgress).toHaveBeenCalledTimes(1);
  expect(directoryProgress).toHaveBeenCalledWith({
    progress: 1,
    bytesTransferred: 10,
    totalBytes: 10,
  });
  expect(mockListeners.size).toBe(0);
});

it('drops late progress while waiting for native cancellation', async () => {
  const controller = new AbortController();
  const progress = jest.fn();
  mockStartCopy.mockReturnValueOnce('cancel');
  mockWait.mockRejectedValueOnce(Object.assign(new Error('cancelled'), { code: 'CANCELLED' }));
  const local = nativeCopyFile('file:///src', 'file:///dest', controller.signal, progress);
  emitProgress('cancel', 2);
  controller.abort();
  emitProgress('cancel', 10);
  await expect(local).rejects.toMatchObject({ name: 'AbortError' });
  expect(progress).toHaveBeenCalledTimes(1);
  expect(mockListeners.size).toBe(0);
});
