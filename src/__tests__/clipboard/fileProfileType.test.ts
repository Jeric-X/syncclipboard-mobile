import { createContentFromFile } from '@/utils/clipboard/clipboardContentUtils';
import { classifyFileName } from '@/utils/fileCategory';

jest.mock('@/services/clipboard/LocalClipboard', () => ({}));
jest.mock('@/utils/fileActions', () => ({}));
jest.mock('@/utils/fileStorage', () => ({
  prepareTempFilePath: (name: string) => 'file:///tmp/' + name,
}));
jest.mock('native-util', () => ({ nativeCopyFile: jest.fn() }));
jest.mock('@/utils/hash', () => ({
  calculateFileHash: jest.fn().mockResolvedValue('bytes'),
  calculateFileProfileHash: jest.fn().mockResolvedValue('profile'),
}));

it.each([
  ['photo.JPG', undefined, 'Image'],
  ['photo.jPeG', 'application/octet-stream', 'Image'],
  ['photo.gif', undefined, 'Image'],
  ['photo.BmP', undefined, 'Image'],
  ['photo.png', undefined, 'Image'],
  ['diagram.SVG', 'image/svg+xml', 'File'],
  ['photo.heif', 'image/heif', 'File'],
  ['photo.HEIC', 'image/heic', 'File'],
  ['photo.webp', 'image/webp', 'File'],
  ['photo.avif', 'image/avif', 'File'],
  ['photo.tiff', 'image/tiff', 'File'],
  ['no-extension', 'image/png', 'File'],
  ['photo.png.zip', 'image/png', 'File'],
] as const)(
  'creates the desktop %s profile regardless of source MIME',
  async (name, mime, type) => {
    const profile = await createContentFromFile('file:///picked/' + name, name, mime, 12);
    expect(profile.type).toBe(type);
    expect(profile.localClipboardHash).toBe(type === 'Image' ? 'bytes' : 'profile');
  }
);

it.each(['drawing.svg', 'photo.heif'])('uses the image-file icon for %s', (name) => {
  expect(classifyFileName(name)).toBe('ImageFile');
});
