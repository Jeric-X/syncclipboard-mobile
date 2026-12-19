import { Platform } from 'react-native';
import * as MediaLibrary from 'expo-media-library';
import { saveImageToPhotoLibrary } from 'native-util';
import { saveToGallery } from '@/utils/fileActions';

jest.mock('expo-media-library', () => ({
  requestPermissionsAsync: jest.fn(),
  Asset: { create: jest.fn() },
}));
jest.mock('native-util', () => ({ saveImageToPhotoLibrary: jest.fn() }));
jest.mock('expo-intent-launcher', () => ({}));
jest.mock('expo-sharing', () => ({}));
jest.mock('expo-file-system/legacy', () => ({}));
jest.mock('@/i18n', () => ({ t: (key: string) => key }));

const originalPlatform = Platform.OS;
const permissions = jest.mocked(MediaLibrary.requestPermissionsAsync);
const createAsset = jest.mocked(MediaLibrary.Asset.create);

beforeEach(() => {
  Platform.OS = 'ios';
  jest.clearAllMocks();
  permissions.mockResolvedValue({ status: 'granted' } as MediaLibrary.PermissionResponse);
});

afterEach(() => {
  Platform.OS = originalPlatform;
});

it.each(['a.HEIC', 'b.heif', 'c.png', 'd.jpg', 'scan.tiff'])(
  'passes the original %s to the iOS photo library',
  async (name) => {
    const uri = 'file:///history/' + name;
    await saveToGallery(uri);
    expect(permissions).not.toHaveBeenCalled();
    expect(createAsset).not.toHaveBeenCalled();
    expect(saveImageToPhotoLibrary).toHaveBeenCalledWith(uri);
  }
);

it('propagates a denied save and lets the user retry the same image', async () => {
  const uri = 'file:///history/photo.heic';
  jest.mocked(saveImageToPhotoLibrary).mockRejectedValueOnce(new Error('permission denied'));
  await expect(saveToGallery(uri)).rejects.toThrow('permission denied');
  await saveToGallery(uri);
  expect(saveImageToPhotoLibrary).toHaveBeenCalledTimes(2);
});

describe('Android gallery saves', () => {
  const uri = 'file:///history/photo.png';

  beforeEach(() => {
    Platform.OS = 'android';
  });

  it('creates one asset from the original URI for concurrent saves', async () => {
    await Promise.all([saveToGallery(uri), saveToGallery(uri)]);

    expect(permissions).toHaveBeenCalledTimes(1);
    expect(permissions).toHaveBeenCalledWith();
    expect(createAsset).toHaveBeenCalledTimes(1);
    expect(createAsset).toHaveBeenCalledWith(uri);
    expect(saveImageToPhotoLibrary).not.toHaveBeenCalled();
  });

  it('skips creation on permission denial and requests permission again on retry', async () => {
    permissions.mockResolvedValueOnce({ status: 'denied' } as MediaLibrary.PermissionResponse);
    await expect(saveToGallery(uri)).rejects.toThrow('Media library permission denied');
    expect(createAsset).not.toHaveBeenCalled();

    await saveToGallery(uri);
    expect(permissions).toHaveBeenCalledTimes(2);
    expect(createAsset).toHaveBeenCalledWith(uri);
  });

  it('propagates asset creation failures and allows retrying the same image', async () => {
    createAsset.mockRejectedValueOnce(new Error('out of space'));
    await expect(saveToGallery(uri)).rejects.toThrow('out of space');

    await saveToGallery(uri);
    expect(createAsset).toHaveBeenCalledTimes(2);
  });
});
