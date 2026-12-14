import * as Clipboard from 'expo-clipboard';
import * as FileSystem from 'expo-file-system';

jest.mock('expo-modules-core', () => ({ requireNativeModule: jest.fn() }));
jest.mock('@/utils/clipboardProxy', () => ({
  getStringAsync: jest.fn(),
  hasImageAsync: jest.fn(),
  saveImageToFileAsync: jest.fn(),
}));

jest.mock('@/utils/index', () => ({
  isTextInvalid: (text?: string | null) => text == null,
}));

import { localClipboard } from '@/services/clipboard/LocalClipboard';
import type { ClipboardContent } from '@/types/clipboard';

const MockedFile = FileSystem.File as unknown as jest.Mock;

describe('LocalClipboard.setTextContent', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('copies full text from fileUri when text content only contains a preview', async () => {
    const fullText = '完整文本'.repeat(500);
    const fileText = jest.fn().mockResolvedValue(fullText);
    MockedFile.mockImplementation((uri: string) => ({
      uri,
      text: fileText,
    }));

    const content: ClipboardContent = {
      type: 'Text',
      text: '完整文本'.repeat(20) + '...',
      fileUri: 'file://documents/full-text.txt',
      fileName: 'full-text.txt',
      fileSize: fullText.length,
      profileHash: 'full-text-hash',
      localClipboardHash: 'full-text-hash',
      hasData: true,
      timestamp: Date.now(),
    };

    await localClipboard.setTextContent(content);

    expect(fileText).toHaveBeenCalledTimes(1);
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith(fullText);
  });

  describe('when File API cannot read the text file', () => {
    const content: ClipboardContent = {
      type: 'Text',
      text: '预览...',
      fileUri: 'file:///documents/%E4%B8%AD%20%25.txt',
      hasData: true,
      profileHash: 'fallback-hash',
    };

    beforeEach(() => {
      MockedFile.mockImplementation((uri: string) => ({
        uri,
        text: jest.fn().mockRejectedValue(new Error('file api failed')),
      }));
    });

    it('preserves UTF-8 text and the escaped file URI', async () => {
      const fullText = '中文 😀 100% + %2F\n'.repeat(100);
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(new Response(new TextEncoder().encode(fullText)));

      await expect(localClipboard.setTextContent(content)).resolves.toBe(content);
      expect(global.fetch).toHaveBeenCalledWith(content.fileUri);
      expect(Clipboard.setStringAsync).toHaveBeenCalledWith(fullText);
    });

    it('drops the full text hash on 404', async () => {
      const response = new Response('File not found', { status: 404 });
      jest.spyOn(global, 'fetch').mockResolvedValue(response);

      await expect(localClipboard.setTextContent(content)).resolves.toEqual({
        type: 'Text',
        text: content.text,
        hasData: false,
      });
      expect(response.bodyUsed).toBe(false);
      expect(Clipboard.setStringAsync).toHaveBeenCalledWith(content.text);
    });
  });
});
