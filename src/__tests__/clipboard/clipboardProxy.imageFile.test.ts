import { nativeHasClipboardImage, nativeSaveClipboardImageToFile } from 'native-util';
import { hasImageAsync, saveImageToFileAsync } from '@/utils/clipboardProxy';

jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('native-util', () => ({
  nativeHasClipboardImage: jest.fn(),
  nativeSaveClipboardImageToFile: jest.fn(),
}));
jest.mock('@/services/overlay/OverlayManager', () => ({
  acquireClipboardOverlay: jest.fn().mockResolvedValue(null),
}));
jest.mock('@/services/ConfigService', () => ({}));
jest.mock('expo-clipboard', () => ({}));
jest.mock('clipboard-overlay', () => ({}));
jest.mock('shizuku-clipboard', () => ({}));

it('reads an iOS pasteboard image through the native file bridge', async () => {
  const directory = 'file:///cache/clipboard/';
  const file = { filePath: directory + 'original.jpg', mimeType: 'image/jpeg' };
  jest.mocked(nativeSaveClipboardImageToFile).mockResolvedValue({ ...file, width: 45, height: 32 });

  await expect(saveImageToFileAsync(directory)).resolves.toMatchObject(file);
  expect(nativeSaveClipboardImageToFile).toHaveBeenCalledWith(directory);
});

it('recognizes image representations reported by the native reader', async () => {
  jest.mocked(nativeHasClipboardImage).mockResolvedValue(true);
  await expect(hasImageAsync()).resolves.toBe(true);
});
