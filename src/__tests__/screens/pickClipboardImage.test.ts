import { launchImageLibraryAsync } from 'expo-image-picker';
import { pickClipboardImage } from '@/screens/pickClipboardImage';

jest.mock('expo-image-picker', () => ({ launchImageLibraryAsync: jest.fn() }));

describe('pickClipboardImage', () => {
  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(123);
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([
    [null, 'file:///cache/photo.PNG?preview=1#asset.jpg', 'image_123.PNG'],
    ['', 'file:///cache/selected%20photo.heic', 'image_123.heic'],
    [undefined, 'file:///cache.png/photo', 'image_123.jpg'],
    [null, 'file:///cache/photo.', 'image_123.jpg'],
    ['Original.HEIF', 'file:///cache/export.jpeg', 'Original.HEIF'],
  ] as const)('names %s from %s', async (fileName, uri, expected) => {
    const asset = { uri, fileName, height: 120, width: 160 };
    jest.mocked(launchImageLibraryAsync).mockResolvedValue({ canceled: false, assets: [asset] });
    await expect(pickClipboardImage()).resolves.toEqual({
      canceled: false,
      asset: { ...asset, fileName: expected },
    });
  });

  it('preserves cancellation', async () => {
    jest.mocked(launchImageLibraryAsync).mockResolvedValue({ canceled: true, assets: null });
    await expect(pickClipboardImage()).resolves.toEqual({ canceled: true, asset: undefined });
  });
});
