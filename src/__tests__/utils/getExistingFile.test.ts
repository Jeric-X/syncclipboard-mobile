import { Directory, File } from 'expo-file-system';
import { getExistingFile } from '@/utils/getExistingFile';

const existing = { exists: true } as File;
beforeEach(() => {
  jest.mocked(File).mockReset().mockReturnValue(existing);
});

test.each(['file:///tmp/a%20b.txt', 'content://provider/document/123'])(
  'passes an existing URI to the file system unchanged: %s',
  (uri) => {
    expect(getExistingFile(uri)).toBe(existing);
    expect(File).toHaveBeenCalledWith(uri);
  }
);

test('uses a filesystem path as a literal path component, including special characters', () => {
  const path = '/data/user/0/a #100%.txt';
  expect(getExistingFile(path)).toBe(existing);
  expect(File).toHaveBeenCalledWith('file:///', path);
});

test('resolves relative paths against the supplied directory', () => {
  const base = new Directory('file:///cache');
  expect(getExistingFile('photos/a.png', base)).toBe(existing);
  expect(File).toHaveBeenCalledWith(base, 'photos/a.png');
  expect(getExistingFile('photos/a.png')).toBeUndefined();
});

test('accepts a File directly and returns undefined for missing or unreadable files', () => {
  expect(getExistingFile(existing)).toBe(existing);
  expect(getExistingFile(undefined)).toBeUndefined();
  expect(File).not.toHaveBeenCalled();
  jest.mocked(File).mockReturnValueOnce({ exists: false } as File);
  expect(getExistingFile('file:///missing')).toBeUndefined();
  jest.mocked(File).mockImplementationOnce(() => {
    throw new Error('Unreadable URI');
  });
  expect(getExistingFile('file:///unreadable')).toBeUndefined();
});
