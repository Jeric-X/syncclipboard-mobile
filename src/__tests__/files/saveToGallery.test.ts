import { Platform } from 'react-native';
import * as MediaLibrary from 'expo-media-library';
import { saveImageToPhotoLibrary } from 'native-util';
import { saveToGallery } from '@/utils/fileActions';

jest.mock('expo-media-library', () => ({
  requestPermissionsAsync: jest.fn(),
  createAssetAsync: jest.fn(),
}));
jest.mock('native-util', () => ({ saveImageToPhotoLibrary: jest.fn() }));
jest.mock('expo-intent-launcher', () => ({}));
jest.mock('expo-sharing', () => ({}));
jest.mock('expo-file-system/legacy', () => ({}));
jest.mock('@/i18n', () => ({ t: (key: string) => key }));

const originalPlatform = Platform.OS;
const permissions = jest.mocked(MediaLibrary.requestPermissionsAsync);

beforeEach(() => {
  Platform.OS = 'ios';
  jest.clearAllMocks();
  permissions.mockResolvedValue({ status: 'granted' } as MediaLibrary.PermissionResponse);
});

afterEach(() => {
  Platform.OS = originalPlatform;
});

it.each(['a.HEIC', 'b.heif', 'c.png', 'd.jpg'])(
  'adds the original %s with add-only access',
  async (name) => {
    const uri = 'file:///history/' + name;
    await saveToGallery(uri);
    expect(permissions).toHaveBeenCalledWith(true);
    expect(saveImageToPhotoLibrary).toHaveBeenCalledWith(uri);
  }
);

it.each(['report.pdf', 'drawing.svg'])(
  'rejects %s before requesting photo access',
  async (name) => {
    await expect(saveToGallery('file:///history/' + name)).rejects.toThrow();
    expect(permissions).not.toHaveBeenCalled();
  }
);

it('does not save when add-only access is denied', async () => {
  permissions.mockResolvedValue({ status: 'denied' } as MediaLibrary.PermissionResponse);
  await expect(saveToGallery('file:///history/photo.heic')).rejects.toThrow('permission denied');
  expect(saveImageToPhotoLibrary).not.toHaveBeenCalled();
});

it('uses the existing Android media library flow', async () => {
  Platform.OS = 'android';
  const uri = 'file:///history/photo.png';
  await saveToGallery(uri);
  expect(permissions).toHaveBeenCalledWith();
  expect(MediaLibrary.createAssetAsync).toHaveBeenCalledWith(uri);
  expect(saveImageToPhotoLibrary).not.toHaveBeenCalled();
});
