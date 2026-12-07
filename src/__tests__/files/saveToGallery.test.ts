import { Platform } from 'react-native';
import * as MediaLibrary from 'expo-media-library';
import { saveImageToPhotoLibrary } from 'native-util';
import { saveToGallery } from '@/utils/fileActions';
import { classifyFileName } from '@/utils/fileCategory';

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

it.each(['a.HEIC', 'b.heif', 'c.png', 'd.jpg', 'scan.tiff'])(
  'passes the original %s to the iOS photo library',
  async (name) => {
    const uri = 'file:///history/' + name;
    await saveToGallery(uri);
    expect(permissions).not.toHaveBeenCalled();
    expect(saveImageToPhotoLibrary).toHaveBeenCalledWith(uri);
  }
);

it.each(['report.pdf', 'drawing.svg', 'unknown.prm'])(
  'rejects %s before requesting photo access',
  async (name) => {
    await expect(saveToGallery('file:///history/' + name)).rejects.toThrow();
    expect(saveImageToPhotoLibrary).not.toHaveBeenCalled();
    expect(permissions).not.toHaveBeenCalled();
  }
);

it('classifies SVG as a regular file', () => {
  expect(classifyFileName('drawing.SVG')).toBe('File');
});

it('propagates a denied save and lets the user retry the same image', async () => {
  const uri = 'file:///history/photo.heic';
  jest.mocked(saveImageToPhotoLibrary).mockRejectedValueOnce(new Error('permission denied'));
  await expect(saveToGallery(uri)).rejects.toThrow('permission denied');
  await saveToGallery(uri);
  expect(saveImageToPhotoLibrary).toHaveBeenCalledTimes(2);
});

it('uses the existing Android media library flow', async () => {
  Platform.OS = 'android';
  const uri = 'file:///history/photo.png';
  await saveToGallery(uri);
  expect(permissions).toHaveBeenCalledWith();
  expect(MediaLibrary.createAssetAsync).toHaveBeenCalledWith(uri);
  expect(saveImageToPhotoLibrary).not.toHaveBeenCalled();
});
