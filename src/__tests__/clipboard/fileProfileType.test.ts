import { createHash } from 'crypto';
import { nativeCalculateFileHash } from 'native-util';
import {
  contentFromCopiedFile,
  createContentFromFile,
} from '@/utils/clipboard/clipboardContentUtils';
import { classifyFileName } from '@/utils/fileCategory';

jest.mock('@/services/clipboard/LocalClipboard', () => ({}));
jest.mock('@/utils/fileActions', () => ({}));
jest.mock('@/utils/fileStorage', () => ({
  prepareTempFilePath: (name: string) => 'file:///tmp/' + name,
}));
const bytesHash = createHash('sha256').update('image bytes').digest('hex').toUpperCase();

beforeEach(() => {
  jest.mocked(nativeCalculateFileHash).mockClear().mockResolvedValue(bytesHash);
});

it.each([
  ['photo.JPG', undefined, 'Image', 'bytes'],
  ['photo.jPeG', 'application/octet-stream', 'Image', 'bytes'],
  ['photo.gif', undefined, 'Image', 'bytes'],
  ['photo.BmP', undefined, 'Image', 'bytes'],
  ['photo.png', undefined, 'Image', 'bytes'],
  ['diagram.SVG', 'image/svg+xml', 'File', 'bytes'],
  ['photo.heif', 'image/heif', 'File', 'bytes'],
  ['photo.HEIC', 'image/heic', 'File', 'bytes'],
  ['photo.webp', 'image/webp', 'File', 'bytes'],
  ['photo.avif', 'image/avif', 'File', 'bytes'],
  ['photo.tiff', 'image/tiff', 'File', 'bytes'],
  ['no-extension', 'image/png', 'File', 'profile'],
  ['photo.png.zip', 'image/png', 'File', 'profile'],
] as const)(
  'creates the desktop %s profile regardless of source MIME',
  async (name, mime, type, hashKind) => {
    const profile = await createContentFromFile('file:///picked/' + name, name, mime, 12);
    expect(profile.type).toBe(type);
    const profileHash = createHash('sha256')
      .update(`${name}|${bytesHash}`)
      .digest('hex')
      .toUpperCase();
    expect(profile.profileHash).toBe(profileHash);
    expect(profile.localClipboardHash).toBe(hashKind === 'bytes' ? bytesHash : profileHash);
    expect(nativeCalculateFileHash).toHaveBeenCalledTimes(1);
  }
);

it.each(['drawing.svg', 'photo.heif'])('uses the image-file icon for %s', (name) => {
  expect(classifyFileName(name)).toBe('ImageFile');
});

it('reports bytes for a picked file and ignores progress after cancellation', async () => {
  const controller = new AbortController();
  const progress = jest.fn();
  jest.mocked(nativeCalculateFileHash).mockImplementationOnce(async (_uri, _signal, report) => {
    report?.(0, 1, 0);
    report?.(0.25, 3, 12);
    controller.abort();
    report?.(1, 12, 12);
    return bytesHash;
  });
  await expect(
    contentFromCopiedFile(
      'file:///picked/cache',
      'photo.png',
      controller.signal,
      undefined,
      progress
    )
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(progress.mock.calls).toEqual([
    [{ progress: 0, bytesTransferred: 1, totalBytes: 0 }],
    [{ progress: 0.25, bytesTransferred: 3, totalBytes: 12 }],
  ]);
});

it('can retry an image import cancelled during hashing', async () => {
  const controller = new AbortController();
  jest.mocked(nativeCalculateFileHash).mockImplementationOnce(async (_uri, signal) => {
    expect(signal).toBe(controller.signal);
    controller.abort();
    throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
  });
  const prepare = (signal: AbortSignal) =>
    createContentFromFile('file:///picked/photo.png', 'photo.png', 'image/png', 12, { signal });

  await expect(prepare(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  await expect(prepare(new AbortController().signal)).resolves.toMatchObject({
    localClipboardHash: bytesHash,
  });
  expect(nativeCalculateFileHash).toHaveBeenCalledTimes(2);
});
