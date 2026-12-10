import { nativeUnzipFile, nativeZipFiles, type ZipProgressEvent } from 'native-util';

jest.mock('native-util', () => jest.requireActual('../../../modules/native-util/src'));
jest.mock('expo-modules-core', () => ({
  requireNativeModule: () => ({
    startZipFiles: () => 'zip',
    startUnzipFile: () => 'unzip',
    addListener: (name: string, listener: (event: ZipProgressEvent) => void) =>
      mockAddListener(name, listener),
    waitForJob: () => mockWait(),
    cancelJob: (jobId: string) => mockCancel(jobId),
  }),
}));

const mockAddListener = jest.fn((_name: string, _listener: (event: ZipProgressEvent) => void) => ({
  remove: jest.fn(),
}));
const mockWait = jest.fn();
const mockCancel = jest.fn().mockResolvedValue(undefined);

beforeEach(() => jest.clearAllMocks());

it.each(['zip', 'unzip'])(
  '%s stops forwarding progress as soon as it is cancelled',
  async (jobId) => {
    const controller = new AbortController();
    const onProgress = jest.fn();
    let rejectJob!: (reason: Error) => void;
    mockWait.mockReturnValueOnce(
      new Promise<void>((_, reject) => {
        rejectJob = reject;
      })
    );
    const task =
      jobId === 'zip'
        ? nativeZipFiles(['input'], 'archive', controller.signal, onProgress)
        : nativeUnzipFile('archive', 'output', controller.signal, onProgress);

    const [, emit] = mockAddListener.mock.calls[0];
    emit({ jobId, progress: 0.5, bytesWritten: 5, totalBytes: 10 });
    expect(onProgress).toHaveBeenCalledWith({ progress: 0.5, bytesTransferred: 5, totalBytes: 10 });

    controller.abort();
    expect(mockCancel).toHaveBeenCalledWith(jobId);
    emit({ jobId, progress: 1, bytesWritten: 10, totalBytes: 10 });
    rejectJob(new Error('Operation was cancelled'));
    await expect(task).rejects.toMatchObject({ name: 'AbortError' });
    expect(onProgress).toHaveBeenCalledTimes(1);
  }
);
