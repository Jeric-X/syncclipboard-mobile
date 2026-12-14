import { File } from 'expo-file-system';
import { saveFile, saveHistoryFile } from '@/utils/fileStorage';

const data = new Uint8Array([1, 2, 3]);
const uri = 'file:///saved.bin';

describe.each([
  { name: 'saveFile', save: () => saveFile('File', 'hash', data.buffer, '.bin') },
  {
    name: 'saveHistoryFile',
    save: () => saveHistoryFile('File', 'hash', 'saved.bin', data.buffer),
  },
])('$name', ({ save }) => {
  it('写入完成后才返回 URI', async () => {
    const pending = Promise.withResolvers<void>();
    const write = jest.fn(() => pending.promise);
    jest.mocked(File).mockReturnValue({ uri, exists: false, write } as unknown as File);
    const done = jest.fn();
    const result = save();
    void result.then(done);
    await new Promise(setImmediate);
    expect(write).toHaveBeenCalledWith(data);
    expect(done).not.toHaveBeenCalled();
    pending.resolve();
    await expect(result).resolves.toBe(uri);
  });

  it('异步写入失败时向调用方传递错误', async () => {
    const error = new Error('write failed');
    const write = jest.fn().mockRejectedValue(error);
    jest.mocked(File).mockReturnValue({ uri, exists: false, write } as unknown as File);
    await expect(save()).rejects.toBe(error);
  });

  it('已有文件直接复用', async () => {
    const write = jest.fn();
    jest.mocked(File).mockReturnValue({ uri, exists: true, write } as unknown as File);
    await expect(save()).resolves.toBe(uri);
    expect(write).not.toHaveBeenCalled();
  });
});
