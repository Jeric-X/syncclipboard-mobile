import axios, { type AxiosAdapter } from 'axios';
import { SyncClipboardClient } from '@/api/clients/SyncClipboardClient';

afterEach(() => jest.restoreAllMocks());

it('上传保留剪贴板原文，调试日志只记录文本长度', async () => {
  const text = '剪贴板内容-123456';
  const log = jest.spyOn(console, 'log').mockImplementation(() => {});
  let uploadedText: string | undefined;
  const adapter: AxiosAdapter = async (config) => {
    uploadedText = JSON.parse(config.data).text;
    return { config, data: '', status: 200, statusText: 'OK', headers: {} };
  };
  jest.replaceProperty(axios.defaults, 'adapter', adapter);
  const client = new SyncClipboardClient({ baseURL: 'https://sync.example.com' });

  await client.putClipboard({ type: 'Text', text, hasData: false });

  expect(uploadedText).toBe(text);
  expect(log).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ textLength: text.length })
  );
  expect(JSON.stringify(log.mock.calls)).not.toContain(text);
});
