import {
  createUploadTask,
  FileSystemSessionType,
  FileSystemUploadType,
} from 'expo-file-system/legacy';
import { nativeUploadFile } from '../../modules/native-util/src';

jest.unmock('../../modules/native-util/src');
jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('expo-modules-core', () => ({ requireOptionalNativeModule: () => null }));
jest.mock('expo-file-system/legacy', () => ({
  createUploadTask: jest.fn(),
  FileSystemSessionType: { BACKGROUND: 0, FOREGROUND: 1 },
  FileSystemUploadType: { BINARY_CONTENT: 0 },
}));

const url = 'https://example.test/file/archive.zip';
const uri = 'file:///tmp/archive.zip';
const headers = { Authorization: 'Basic test', 'Content-Type': 'application/octet-stream' };
const uploadAsync = jest.fn();
const cancelAsync = jest.fn();
const createTask = jest.mocked(createUploadTask);

beforeEach(() => {
  jest.resetAllMocks();
  cancelAsync.mockResolvedValue(undefined);
  createTask.mockReturnValue({ uploadAsync, cancelAsync } as unknown as ReturnType<
    typeof createUploadTask
  >);
});

it('uploads the file URI with binary PUT and forwards byte progress', async () => {
  uploadAsync.mockResolvedValue({ status: 201 });
  const progress = jest.fn();
  const pending = nativeUploadFile(url, headers, uri, undefined, progress);
  expect(createTask).toHaveBeenCalledWith(
    url,
    uri,
    {
      headers,
      httpMethod: 'PUT',
      sessionType: FileSystemSessionType.FOREGROUND,
      uploadType: FileSystemUploadType.BINARY_CONTENT,
    },
    expect.any(Function)
  );
  createTask.mock.calls[0][3]?.({ totalBytesSent: 2, totalBytesExpectedToSend: 8 });
  expect(progress).toHaveBeenCalledWith({ progress: 0.25, bytesTransferred: 2, totalBytes: 8 });
  await pending;
});

it('rejects HTTP errors with the response status and body', async () => {
  uploadAsync.mockResolvedValue({ status: 409, body: 'conflict' });
  await expect(nativeUploadFile(url, headers, uri)).rejects.toThrow('HTTP 409: conflict');
});

it('propagates transport failures', async () => {
  uploadAsync.mockRejectedValue(new Error('offline'));
  await expect(nativeUploadFile(url, headers, uri)).rejects.toThrow('offline');
});

it('does not create an upload for a previously aborted signal', async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(nativeUploadFile(url, headers, uri, controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(createTask).not.toHaveBeenCalled();
});

it('cancels the active task and does not report success after an abort', async () => {
  uploadAsync.mockResolvedValue({ status: 200 });
  const controller = new AbortController();
  const pending = nativeUploadFile(url, headers, uri, controller.signal);
  controller.abort();
  expect(cancelAsync).toHaveBeenCalledTimes(1);
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
});

it('treats an empty native result as cancellation', async () => {
  uploadAsync.mockResolvedValue(null);
  await expect(nativeUploadFile(url, headers, uri)).rejects.toMatchObject({ name: 'AbortError' });
});
