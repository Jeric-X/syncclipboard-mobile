import {
  nativeCalculateFileHash,
  nativeCalculateFileMD5Base64,
  type HashProgressEvent,
} from 'native-util';
import { createContentFromMultipleFiles } from '@/utils/clipboard/clipboardContentUtils';

jest.mock('@/services/clipboard/LocalClipboard', () => ({}));
jest.mock('@/utils/fileActions', () => ({}));
jest.mock('@/utils/fileStorage', () => ({ prepareTempFilePath: () => 'file:///group.zip' }));
jest.mock('native-util', () => jest.requireActual('../../../modules/native-util/src'));
jest.mock('expo-modules-core', () => ({
  requireNativeModule: () => ({
    startCalculateFileHash: () => mockStart('sha'),
    startCalculateFileMD5Base64: () => mockStart('md5'),
    waitForJob: (id: string) => mockWait(id),
    cancelJob: (id: string) => mockCancel(id),
    addListener: (name: string, listener: Listener) => {
      expect(name).toBe('onHashProgress');
      mockListeners.add(listener);
      return { remove: () => mockListeners.delete(listener) };
    },
  }),
}));

type Listener = (event: HashProgressEvent) => void;
const mockListeners = new Set<Listener>();
const mockStart = jest.fn((algorithm: string) => algorithm);
const mockWait = jest.fn();
const mockCancel = jest.fn().mockResolvedValue(undefined);
const uri = 'file:///same';
const aborted = { name: 'AbortError' };

function report(jobId: string, progress: number, bytesRead: number, totalBytes: number) {
  for (const listener of mockListeners) {
    listener({ jobId, progress, bytesRead, totalBytes });
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  mockListeners.clear();
});

describe.each([
  ['SHA-256', nativeCalculateFileHash, 'A'.repeat(64)],
  ['MD5', nativeCalculateFileMD5Base64, '1B2M2Y8AsgTpgAmY7PhCfg=='],
] as const)('%s', (_, hash, digest) => {
  it('skips a pre-cancelled job', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(hash(uri, controller.signal, jest.fn())).rejects.toMatchObject(aborted);
    expect(mockStart).not.toHaveBeenCalled();
    expect(mockWait).not.toHaveBeenCalled();
  });

  it('rejects a result already queued when the caller cancels', async () => {
    const controller = new AbortController();
    mockWait.mockResolvedValueOnce(digest);
    const result = hash(uri, controller.signal);
    controller.abort();
    await expect(result).rejects.toMatchObject(aborted);
  });

  it('isolates a retry while the cancelled native job is still running', async () => {
    const controller = new AbortController();
    const previous = jest.fn();
    const retry = jest.fn();
    let fail!: (error: Error) => void;
    mockStart.mockReturnValueOnce('old').mockReturnValueOnce('new');
    mockWait
      .mockReturnValueOnce(
        new Promise((_, reject) => {
          fail = reject;
        })
      )
      .mockResolvedValueOnce(digest);
    const first = hash(uri, controller.signal, previous);
    report('old', 0.25, 1, 4);
    controller.abort();
    const second = hash(uri, undefined, retry);
    report('old', 1, 4, 4);
    report('new', 0, 2, 0);
    report('new', 1, 3, 3);
    expect(mockCancel.mock.calls).toEqual([['old']]);
    fail(new Error('late read failure'));
    await expect(first).rejects.toMatchObject(aborted);
    await expect(second).resolves.toBe(digest);
    expect(previous.mock.calls).toEqual([[0.25, 1, 4]]);
    expect(retry.mock.calls).toEqual([
      [0, 2, 0],
      [1, 3, 3],
    ]);
    expect(mockListeners.size).toBe(0);
  });

  it('preserves native failures and removes the listener', async () => {
    mockWait.mockRejectedValueOnce(new Error('read failed'));
    await expect(hash(uri, undefined, jest.fn())).rejects.toThrow('read failed');
    expect(mockListeners.size).toBe(0);
  });
});

it('routes concurrent SHA and MD5 updates including empty files', async () => {
  const sha = jest.fn();
  const md5 = jest.fn();
  mockWait.mockResolvedValueOnce('sha').mockResolvedValueOnce('md5');
  const a = nativeCalculateFileHash(uri, undefined, sha);
  const b = nativeCalculateFileMD5Base64(uri, undefined, md5);
  report('sha', 0.5, 2, 4);
  report('md5', 1, 0, 0);
  report('sha', 1, 4, 4);
  await Promise.all([a, b]);
  expect(sha.mock.calls).toEqual([
    [0.5, 2, 4],
    [1, 4, 4],
  ]);
  expect(md5.mock.calls).toEqual([[1, 0, 0]]);
});

it.each(['during hash', 'on file progress'])(
  'stops group progress when cancelled %s',
  async (when) => {
    const controller = new AbortController();
    const onZipProgress = jest.fn();
    const onProgress = jest.fn(({ current }) => {
      if (current === 2 && when === 'on file progress') {
        controller.abort();
      }
    });
    mockWait.mockResolvedValueOnce('first').mockImplementationOnce(async () => {
      if (when === 'during hash') {
        controller.abort();
      }
      return 'last';
    });
    const files = ['a', 'b'].map((fileName) => ({ fileName, uri: 'file:///' + fileName }));
    const result = createContentFromMultipleFiles(files, {
      signal: controller.signal,
      onProgress,
      onZipProgress,
    });
    await expect(result).rejects.toMatchObject(aborted);
    expect(onProgress).toHaveBeenCalledTimes(when === 'during hash' ? 1 : 2);
    expect(onZipProgress).not.toHaveBeenCalled();
  }
);
