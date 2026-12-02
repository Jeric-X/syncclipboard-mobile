import { downloadForStorage } from '@/services/client/StorageClient';
import { historyService } from '@/services/history/HistoryService';
import type { ISyncClipboardAPI } from '@/api/clients/APIClient';
import { calculateFileHash } from '@/utils/hash';

jest.mock('@/services/history/HistoryService', () => ({
  historyService: { getItem: jest.fn(), addItem: jest.fn() },
}));
jest.mock('@/utils/hash', () => ({ calculateFileHash: jest.fn() }));
jest.mock('@/utils/fileStorage', () => ({
  prepareHistoryFileUri: async (_type: string, _hash: string, name: string) =>
    `file:///history/${name}`,
}));

test('storage downloads persist and return an image byte hash without changing profile identity', async () => {
  jest.mocked(historyService.getItem).mockResolvedValue(null);
  const downloadFile = jest.fn().mockResolvedValue('file:///temp/photo.png');
  jest.mocked(calculateFileHash).mockResolvedValue('image-bytes');
  const result = await downloadForStorage(
    {
      type: 'Image',
      text: 'photo.png',
      fileName: 'photo.png',
      profileHash: 'remote-profile',
      hasData: true,
    },
    { downloadFile } as unknown as ISyncClipboardAPI
  );
  expect(result).toMatchObject({
    profileHash: 'remote-profile',
    localClipboardHash: 'image-bytes',
  });
  expect(historyService.addItem).toHaveBeenCalledWith(
    expect.objectContaining({
      profileHash: 'remote-profile',
      localClipboardHash: 'image-bytes',
    }),
    undefined
  );
});
