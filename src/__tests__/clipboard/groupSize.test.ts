import { nativeZipFiles } from 'native-util';
import { createContentFromMultipleFiles } from '@/utils/clipboard/clipboardContentUtils';
import { clipboardContentToItem, contentToProfileDto } from '@/utils/clipboard/convert';

jest.mock('@/services/clipboard/LocalClipboard', () => ({}));
jest.mock('@/utils/fileActions', () => ({}));
jest.mock('@/utils/fileStorage', () => ({ prepareTempFilePath: () => 'file:///group.zip' }));
jest.mock('native-util', () => ({
  nativeCalculateFileHash: jest.fn().mockResolvedValue('file-hash'),
  nativeZipFiles: jest.fn(),
}));
jest.mock('expo-file-system', () => ({
  File: jest.fn((uri: string) => ({ info: () => ({ size: mockSizes.get(uri) }) })),
}));

const mockSizes = new Map<string, number>();
const files = ['甲.txt', '乙.txt'].map((fileName) => ({ fileName, uri: `file:///${fileName}` }));

it.each([
  [16, 32, 264],
  [4096, 2048, 320],
  [0, 0, 200],
])('Group uses original sizes %i + %i regardless of ZIP size %i', async (first, second, zip) => {
  mockSizes.set(files[0].uri, first);
  mockSizes.set(files[1].uri, second);
  mockSizes.set('file:///group.zip', zip);

  const forward = await createContentFromMultipleFiles(files);
  const reversed = [...files].reverse();
  const backward = await createContentFromMultipleFiles(reversed);

  expect(await contentToProfileDto(forward)).toMatchObject({ type: 'Group', size: first + second });
  expect(clipboardContentToItem(backward).size).toBe(first + second);
  expect(backward.profileHash).toBe(forward.profileHash);
  expect(backward.text).toBe(forward.text);
  expect(nativeZipFiles).toHaveBeenLastCalledWith(
    reversed.map((file) => file.uri),
    'file:///group.zip',
    undefined,
    undefined
  );
});
