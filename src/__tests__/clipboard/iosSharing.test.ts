import { clearSharedPayloads, getSharedPayloads } from 'expo-sharing';
import { readIosShareData } from '@/utils/iosSharing';

const mockList = jest.fn();
jest.mock('expo-file-system', () => ({
  File: jest.fn().mockImplementation(() => ({ exists: true, parentDirectory: { list: mockList } })),
}));
jest.mock('expo-sharing', () => ({ getSharedPayloads: jest.fn(), clearSharedPayloads: jest.fn() }));
jest.mock('@/i18n', () => ({ t: (key: string) => key }));

beforeEach(() => {
  jest.clearAllMocks();
});

it('多文件分享保留最后一个同名附件，文件名与 URI 对应', () => {
  const first = 'file:///group/caf%C3%A9.txt';
  const last = 'file:///group/cafe%CC%81.txt';
  const image = 'file:///group/%E5%9B%BE.png';
  jest.mocked(getSharedPayloads).mockReturnValue([
    { shareType: 'file', value: first },
    { shareType: 'image', value: image },
    { shareType: 'file', value: last },
  ]);

  expect(readIosShareData()).toEqual({
    type: 'multiple',
    uris: [last, image],
    fileNames: ['cafe\u0301.txt', '图.png'],
  });
  expect(clearSharedPayloads).toHaveBeenCalledTimes(1);
  expect(mockList).not.toHaveBeenCalled();
});

it.each([
  { delivered: ['A.txt', 'a.txt'], stored: ['a.txt'] },
  { delivered: ['A.txt', 'a.txt'], stored: ['A.txt', 'a.txt'] },
  { delivered: ['Straße.txt', 'STRASSE.txt'], stored: ['STRASSE.txt'] },
])('只收录 Expo 实际保留下来的文件 $stored', ({ delivered, stored }) => {
  mockList.mockReturnValue(stored.map((name) => ({ name })));
  const uri = (name: string) => 'file:///group/' + encodeURIComponent(name);
  jest
    .mocked(getSharedPayloads)
    .mockReturnValue(delivered.map((name) => ({ shareType: 'file', value: uri(name) })));
  expect(readIosShareData()).toEqual({
    type: 'multiple',
    uris: stored.map(uri),
    fileNames: stored,
  });
});
