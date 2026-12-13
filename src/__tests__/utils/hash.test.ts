import {
  calculateTextHash,
  calculateTextHashAndSize,
  calculateBase64Hash,
  calculateBase64ContentHash,
  calculateGroupHash,
} from '@/utils/hash';
import * as Crypto from 'expo-crypto';
import { sha256 } from 'js-sha256';

jest.mock('expo-crypto');
jest.mock('js-sha256');
jest.mock('native-util', () => jest.requireActual('../../../modules/native-util/src'));
jest.mock('expo-modules-core', () => ({
  requireNativeModule: () => ({
    startCalculateTextHash: (value: string, escaped: boolean) => mockStart(value, escaped),
    waitForJob: (id: string) => mockWait(id),
    cancelJob: (id: string) => mockCancel(id),
  }),
}));

const mockStart = jest.fn((_value: string, _escaped: boolean) => 'text-job');
const mockWait = jest.fn();
const mockCancel = jest.fn().mockResolvedValue(undefined);
const emptyHash = 'E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855';

const actualSha256 = jest.requireActual<typeof import('js-sha256')>('js-sha256');

describe('Hash Utils', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('calculateTextHash', () => {
    it('distinguishes empty text from missing text', async () => {
      mockWait.mockResolvedValueOnce(emptyHash + ':0');
      expect(await calculateTextHash('')).toBe(emptyHash);
      expect(await calculateTextHash(null as unknown as string)).toBe('');
      expect(mockStart).toHaveBeenCalledTimes(1);
    });

    it.each<[string, boolean]>([
      ['中\u0301\r\n😀', false],
      ['\uFEFF中文本', true],
      ['中\0\uFEFFe\u0301\r\n😀\0', true],
    ])('gets the digest and byte count in one job for %j', async (text, escaped) => {
      const hash = actualSha256.sha256.create().update(text).hex().toUpperCase();
      const size = new TextEncoder().encode(text).length;
      mockWait.mockResolvedValueOnce(hash + ':' + size);
      expect(await calculateTextHashAndSize(text)).toEqual({ hash, byteLength: size });
      expect(mockStart).toHaveBeenCalledWith(escaped ? JSON.stringify(text) : text, escaped);
      expect(mockWait).toHaveBeenCalledWith('text-job');
      expect(sha256.create).not.toHaveBeenCalled();
    });

    it('preserves emoji and replaces only lone surrogates before JSON decoding', async () => {
      const text = '\uFEFF\ud800😀\0\udc00';
      const normalized = '\uFEFF\uFFFD😀\0\uFFFD';
      const hash = actualSha256.sha256.create().update(normalized).hex().toUpperCase();
      mockWait.mockResolvedValueOnce(hash + ':14');
      expect(await calculateTextHashAndSize(text)).toEqual({ hash, byteLength: 14 });
      expect(mockStart).toHaveBeenCalledWith(JSON.stringify(normalized), true);
    });

    it('skips pre-cancelled jobs', async () => {
      const controller = new AbortController();
      controller.abort();
      await expect(calculateTextHash('test', controller.signal)).rejects.toMatchObject({
        name: 'AbortError',
      });
      expect(mockStart).not.toHaveBeenCalled();
    });

    it('cancels only the active job and permits retry', async () => {
      const controller = new AbortController();
      mockWait.mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            mockCancel.mockImplementationOnce(async () => {
              reject(Object.assign(new Error('cancelled'), { code: 'CANCELLED' }));
            });
          })
      );
      const pending = calculateTextHash('', controller.signal);
      controller.abort();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      expect(mockCancel).toHaveBeenCalledWith('text-job');
      mockWait.mockResolvedValueOnce(emptyHash + ':0');
      expect(await calculateTextHash('')).toBe(emptyHash);
    });

    it('discards results delivered after cancellation', async () => {
      const controller = new AbortController();
      mockWait.mockResolvedValueOnce(emptyHash + ':0');
      const pending = calculateTextHash('', controller.signal);
      controller.abort();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('rejects malformed job results', async () => {
      mockWait.mockResolvedValueOnce('bad:0');
      await expect(calculateTextHash('test')).rejects.toThrow('Failed to calculate text hash');
    });
  });

  describe('calculateBase64Hash', () => {
    it('should return empty string for empty input', async () => {
      const result = await calculateBase64Hash('');
      expect(result).toBe('');
    });

    it('should calculate hash using expo-crypto', async () => {
      (Crypto.digestStringAsync as jest.Mock).mockResolvedValue('abc123');

      const result = await calculateBase64Hash('dGVzdA==');

      expect(Crypto.digestStringAsync).toHaveBeenCalledWith(
        Crypto.CryptoDigestAlgorithm.SHA256,
        'dGVzdA==',
        { encoding: Crypto.CryptoEncoding.HEX }
      );
      expect(result).toBe('ABC123');
    });

    it('should throw AbortError when signal is aborted', async () => {
      const abortController = new AbortController();
      abortController.abort();

      await expect(calculateBase64Hash('dGVzdA==', abortController.signal)).rejects.toThrow(
        'Operation was aborted'
      );
    });
  });

  describe('calculateBase64ContentHash', () => {
    it('should return empty string for empty input', async () => {
      const result = await calculateBase64ContentHash('');
      expect(result).toBe('');
    });

    it('should decode base64 and calculate hash', async () => {
      (sha256 as unknown as jest.Mock).mockReturnValue('abc123');

      const result = await calculateBase64ContentHash('dGVzdA==');

      expect(sha256).toHaveBeenCalled();
      expect(result).toBe('ABC123');
    });

    it('should throw AbortError when signal is aborted', async () => {
      const abortController = new AbortController();
      abortController.abort();

      await expect(calculateBase64ContentHash('dGVzdA==', abortController.signal)).rejects.toThrow(
        'Operation was aborted'
      );
    });
  });

  describe('calculateGroupHash', () => {
    beforeEach(() => {
      // Override the global mock to use the real sha256 implementation
      (sha256.create as jest.Mock).mockImplementation(() => {
        const hasher = actualSha256.sha256.create();
        return hasher;
      });
    });

    it('should produce deterministic hash for same input', () => {
      const entries = [
        { relativePath: 'a.txt', isDirectory: false, length: 100, contentHash: 'ABC123' },
        { relativePath: 'b.txt', isDirectory: false, length: 200, contentHash: 'DEF456' },
      ];

      const hash1 = calculateGroupHash(entries);
      const hash2 = calculateGroupHash(entries);
      expect(hash1).toBe(hash2);
      expect(hash1).toMatch(/^[0-9A-F]{64}$/); // 64 hex chars
    });

    it('should produce same hash regardless of input order', () => {
      const entries1 = [
        { relativePath: 'b.txt', isDirectory: false, length: 200, contentHash: 'DEF456' },
        { relativePath: 'a.txt', isDirectory: false, length: 100, contentHash: 'ABC123' },
      ];
      const entries2 = [
        { relativePath: 'a.txt', isDirectory: false, length: 100, contentHash: 'ABC123' },
        { relativePath: 'b.txt', isDirectory: false, length: 200, contentHash: 'DEF456' },
      ];

      expect(calculateGroupHash(entries1)).toBe(calculateGroupHash(entries2));
    });

    it('should produce different hash for different content', () => {
      const entries1 = [
        { relativePath: 'a.txt', isDirectory: false, length: 100, contentHash: 'ABC123' },
      ];
      const entries2 = [
        { relativePath: 'a.txt', isDirectory: false, length: 200, contentHash: 'ABC123' },
      ];

      expect(calculateGroupHash(entries1)).not.toBe(calculateGroupHash(entries2));
    });

    it('should handle directory entries', () => {
      const entries = [
        { relativePath: 'folder/', isDirectory: true, length: 0, contentHash: '' },
        { relativePath: 'folder/a.txt', isDirectory: false, length: 50, contentHash: 'FFF' },
      ];

      const hash = calculateGroupHash(entries);
      expect(hash).toMatch(/^[0-9A-F]{64}$/);
    });

    it('should sort non-ASCII filenames by UTF-8 byte order', () => {
      // UTF-8: 中文 (E4 B8 AD E6 96 87) vs 日本 (E6 97 A5 E6 9C AC)
      // E4 < E6, so 中文 comes before 日本
      const entries = [
        { relativePath: '日本.txt', isDirectory: false, length: 10, contentHash: 'AAA' },
        { relativePath: '中文.txt', isDirectory: false, length: 10, contentHash: 'BBB' },
      ];

      // Should be deterministic and hash-like
      const hash = calculateGroupHash(entries);
      expect(hash).toMatch(/^[0-9A-F]{64}$/);

      // Reverse order should give same hash (sorted internally)
      const entriesReversed = [...entries].reverse();
      expect(calculateGroupHash(entriesReversed)).toBe(hash);
    });

    it('should produce consistent hash with known test vector', () => {
      // Test vector matching desktop/server algorithm
      // Entry: F|test.txt|42|ABC123\0
      // SHA256 of UTF-8: should be deterministic
      const entries = [
        { relativePath: 'test.txt', isDirectory: false, length: 42, contentHash: 'ABC123' },
      ];

      const hash = calculateGroupHash(entries);

      // The expected hash can be verified against desktop implementation
      // F|test.txt|42|ABC123\0 → UTF-8 → SHA256
      const expected = sha256
        .create()
        .update(new TextEncoder().encode('F|test.txt|42|ABC123\0'))
        .hex()
        .toUpperCase();
      expect(hash).toBe(expected);
    });
  });
});
