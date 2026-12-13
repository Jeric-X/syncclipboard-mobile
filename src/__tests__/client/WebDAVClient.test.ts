import axios, { AxiosHeaders, type InternalAxiosRequestConfig } from 'axios';
import { fetch } from 'expo/fetch';
import { File } from 'expo-file-system';
import { nativeUploadFile } from 'native-util';
import { WebDAVClient } from '@/api/clients/WebDAVClient';
import type { ClipboardContent } from '@/types/clipboard';

jest.mock('native-util', () => ({ nativeUploadFile: jest.fn() }));

const baseURL = 'https://dav.example.com/team/clip/';
const attachment: ClipboardContent = {
  type: 'File',
  text: '中文 文件.txt',
  fileName: '中文 文件.txt',
  fileUri: 'file:///cache/sample.txt',
  profileHash: 'ABC',
  hasData: true,
};

function multistatus(resource: string, status = 200, href = '/team/clip/') {
  return `<d:multistatus xmlns:d="DAV:"><d:response>
    <d:href>${href}</d:href>
    <d:propstat>
      <d:prop><d:resourcetype>${resource}</d:resourcetype></d:prop>
      <d:status>HTTP/1.1 ${status} Result</d:status>
    </d:propstat>
  </d:response></d:multistatus>`;
}

function deletionResponse(status: number) {
  return { status } as Awaited<ReturnType<typeof fetch>>;
}

function setup(
  status: number,
  data = '',
  url = baseURL,
  responseURL?: string,
  deletePreviousFilesOnPush = false,
  username = 'user',
  probeStatus = status
) {
  const requests: InternalAxiosRequestConfig[] = [];
  jest.mocked(fetch).mockImplementation(async (target, init) => {
    requests.push({
      method: init?.method?.toLowerCase(),
      url: String(target),
      headers: new AxiosHeaders(),
    });
    return deletionResponse(init?.method === 'PROPFIND' ? probeStatus : status);
  });
  class TestClient extends WebDAVClient {
    constructor() {
      super({ baseURL: url, username, password: 'password', deletePreviousFilesOnPush });
      this.client.defaults.adapter = async (config) => {
        requests.push(config);
        const code = config.method === 'put' ? 201 : status;
        const response = {
          config,
          request: { responseURL },
          status: code,
          data,
          headers: {},
          statusText: '',
        };
        if (!config.validateStatus?.(code)) {
          throw new axios.AxiosError('HTTP error', undefined, config, undefined, response);
        }
        return response;
      };
    }
  }
  return { client: new TestClient(), requests };
}

beforeEach(() => {
  jest.mocked(File).mockImplementation(() => ({ exists: true }) as File);
});

afterEach(() => {
  jest.mocked(fetch).mockReset();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

describe('WebDAV 连接测试', () => {
  it('只查询工作目录自身的资源类型，保留子路径和 Basic 鉴权', async () => {
    const { client, requests } = setup(207, multistatus('<d:collection/>'));
    await client.testConnection();
    expect(requests).toHaveLength(1);
    expect(axios.getUri(requests[0])).toBe(baseURL);
    expect(requests[0].method).toBe('propfind');
    expect(requests[0].headers.get('Depth')).toBe('0');
    expect(requests[0].headers.get('Authorization')).toBe('Basic dXNlcjpwYXNzd29yZA==');
    expect(requests[0].data).toContain('resourcetype');
  });

  it('绝对地址需要与请求同源，允许显式默认端口', async () => {
    const xml = multistatus('<d:collection/>', 200, 'https://DAV.example.com:443/team/clip/');
    await setup(207, xml).client.testConnection();
    const other = xml.replace('DAV.example.com', 'other.example.com');
    await expect(setup(207, other).client.testConnection()).rejects.toThrow();
  });

  it('重定向后匹配最终请求地址的目录', async () => {
    const xml = multistatus('<d:collection/>', 200, '/storage/user/');
    await setup(207, xml, baseURL, 'https://dav.example.com/storage/user/').client.testConnection();
  });

  it('路径分段比较时兼容不同编码，不把编码的斜杠当作分隔符', async () => {
    const url = baseURL + 'user+1@example.com/';
    const xml = multistatus('<d:collection/>', 200, '/team/clip/user%2B1%40example.com/');
    await setup(207, xml, url).client.testConnection();
    const other = xml.replace('clip/user', 'clip%2Fuser');
    await expect(setup(207, other, url).client.testConnection()).rejects.toThrow();
  });

  it.each([
    [200, '<html>login</html>'],
    [207, multistatus('')],
    [207, multistatus('<d:collection/>', 403)],
    [207, multistatus('<d:collection/>', 200, '/team/clip/child/')],
    [207, multistatus('<d:collection/>').replace('DAV:', 'urn:other')],
    [207, '<broken>'],
    [401, ''],
  ] as const)('拒绝无效目录响应 %i %s', async (status, data) => {
    await expect(setup(status, data).client.testConnection()).rejects.toThrow();
  });
});

describe('WebDAV 上传', () => {
  it.each([403, 405, 409, 500])(
    'MKCOL 返回 %i 时记录警告，按顺序上传附件和记录',
    async (status) => {
      const { client, requests } = setup(status);
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      jest.mocked(nativeUploadFile).mockImplementationOnce(async () => {
        expect(requests.map((r) => [r.method, axios.getUri(r)])).toEqual([
          ['mkcol', baseURL],
          ['mkcol', baseURL + 'file'],
        ]);
      });
      await client.putContent(attachment);
      expect(warn).toHaveBeenCalledTimes(2);
      expect(nativeUploadFile).toHaveBeenCalledWith(
        baseURL + 'file/' + encodeURIComponent(attachment.text),
        expect.objectContaining({ Authorization: 'Basic dXNlcjpwYXNzd29yZA==' }),
        attachment.fileUri,
        expect.objectContaining({ aborted: false }),
        undefined
      );
      expect(requests).toHaveLength(3);
      expect(axios.getUri(requests[2])).toBe(baseURL + 'SyncClipboard.json');
      expect(JSON.parse(requests[2].data)).toMatchObject({
        dataName: attachment.fileName,
        hasData: true,
      });
    }
  );

  it('短文本只创建工作目录', async () => {
    const { client, requests } = setup(201);
    await client.putContent({ type: 'Text', text: 'hello', hasData: false, profileHash: 'ABC' });
    expect(requests.map((r) => r.method)).toEqual(['mkcol', 'put']);
  });

  it.each(['Text', 'File', 'Image', 'Group'] as const)('%s 缺少本地 URI 时不发布', async (type) => {
    const { client, requests } = setup(201);
    await expect(client.putContent({ ...attachment, type, fileUri: undefined })).rejects.toThrow();
    expect(requests).toHaveLength(0);
  });

  it('附件已被删除时不发布', async () => {
    const { client, requests } = setup(201);
    jest.mocked(File).mockImplementationOnce(() => ({ exists: false }) as File);
    await expect(client.putContent(attachment)).rejects.toThrow('Attachment file not found');
    expect(nativeUploadFile).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
  });

  it.each([
    attachment,
    { type: 'Text', text: 'hello', hasData: false, profileHash: 'ABC' } as const,
  ])('取消 $type 时保留取消错误并停止上传', async (content) => {
    const { client, requests } = setup(201);
    const controller = new AbortController();
    controller.abort();
    await expect(client.putContent(content, { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(nativeUploadFile).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
  });
});

describe('WebDAV 推送前清空专用 file/ 目录', () => {
  const text = { type: 'Text' as const, text: 'hello', hasData: false };

  it.each([204, 404, 403])('短文本删除目录返回 %i 后仍尝试建目录并发布', async (status) => {
    const { client, requests } = setup(status, '', baseURL, undefined, true);
    await client.putClipboard(text);
    expect(fetch).toHaveBeenCalledWith(
      baseURL + 'file/',
      expect.objectContaining({
        method: 'DELETE',
        redirect: 'error',
        headers: { Authorization: 'Basic dXNlcjpwYXNzd29yZA==' },
      })
    );
    expect(requests.map((r) => [r.method, axios.getUri(r)])).toEqual([
      ['mkcol', baseURL],
      ['delete', baseURL + 'file/'],
      ['mkcol', baseURL + 'file'],
      ['put', baseURL + 'SyncClipboard.json'],
    ]);
  });

  it('上传附件前只清理一次，发布记录时不再删除', async () => {
    const { client, requests } = setup(204, '', baseURL, undefined, true);
    jest.mocked(nativeUploadFile).mockImplementationOnce(async () => {
      expect(requests.map((r) => r.method)).toEqual(['mkcol', 'delete', 'mkcol']);
    });
    await client.putContent(attachment);
    expect(nativeUploadFile).toHaveBeenCalledTimes(1);
    expect(requests.map((r) => r.method)).toEqual(['mkcol', 'delete', 'mkcol', 'put']);
  });

  it('短信直接推送文本时等待同一客户端的附件发布完成', async () => {
    const { client, requests } = setup(204, '', baseURL, undefined, true);
    let sms!: Promise<void>;
    jest.mocked(nativeUploadFile).mockImplementationOnce(async () => {
      sms = client.putClipboard(text);
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
    await client.putContent(attachment);
    await sms;
    expect(requests.map((r) => r.method)).toEqual([
      'mkcol',
      'delete',
      'mkcol',
      'put',
      'mkcol',
      'delete',
      'mkcol',
      'put',
    ]);
    expect(JSON.parse(requests[3].data).dataName).toBe(attachment.fileName);
  });

  it.each([204, 504])('取消时等待已发出的删除返回 %i，随后停止推送', async (status) => {
    const controller = new AbortController();
    const { client, requests } = setup(204, '', baseURL + 'cancel' + status, undefined, true);
    jest.mocked(fetch).mockImplementationOnce(async (_, init) => {
      controller.abort();
      expect(init?.signal?.aborted).not.toBe(true);
      return deletionResponse(status);
    });
    await expect(client.putClipboard(text, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(requests.map((r) => r.method)).toEqual(['mkcol']);
  });

  it('新客户端关闭清理后也要等旧客户端的同目录删除完成', async () => {
    const next = setup(204);
    const { client } = setup(204, '', baseURL, undefined, true);
    let push!: Promise<void>;
    jest.mocked(fetch).mockImplementationOnce(async () => {
      client.dispose();
      push = next.client.putClipboard(text);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(next.requests).toHaveLength(0);
      return deletionResponse(204);
    });
    await expect(client.putClipboard(text)).rejects.toMatchObject({ name: 'AbortError' });
    await push;
    expect(next.requests.map((r) => r.method)).toEqual(['mkcol', 'put']);
  });

  it('旧地址中的字面百分号不影响推送', async () => {
    const { client, requests } = setup(201, '', baseURL + '100%/');
    await client.putClipboard(text);
    expect(requests.map((r) => r.method)).toEqual(['mkcol', 'put']);
  });

  it('无法构造认证头时禁止匿名删除', async () => {
    const { client, requests } = setup(204, '', baseURL, undefined, true);
    jest.spyOn(global, 'btoa').mockImplementation(() => {
      throw new Error('Invalid credentials');
    });
    await expect(client.putClipboard(text)).rejects.toThrow('Invalid credentials');
    expect(fetch).not.toHaveBeenCalled();
    expect(requests.some((r) => r.method === 'delete')).toBe(false);
  });

  it('异步删除完成后继续本次推送', async () => {
    const { client, requests } = setup(202, '', baseURL, undefined, true, 'user', 404);
    await client.putContent(attachment);
    expect(requests.map((r) => r.method)).toEqual(['mkcol', 'delete', 'propfind', 'mkcol', 'put']);
    expect(nativeUploadFile).toHaveBeenCalledTimes(1);
  });

  it.each([202, 504])('删除结果不明确（%i）时确认完成后再上传', async (status) => {
    const url = baseURL + status + '/';
    const { client, requests } = setup(status, '', url, undefined, true);
    await expect(client.putContent(attachment)).rejects.toThrow();
    expect(requests.filter((r) => r.method === 'delete')).toHaveLength(1);
    await expect(setup(207, '', url).client.putContent(attachment)).rejects.toThrow();
    expect(nativeUploadFile).not.toHaveBeenCalled();
    await setup(201, '', url, undefined, false, 'other').client.putClipboard(text);
    const redirected = setup(404, '', url);
    jest.mocked(fetch).mockRejectedValueOnce(new Error('Redirect'));
    await expect(redirected.client.putClipboard(text)).rejects.toThrow('Redirect');
    expect(fetch).toHaveBeenLastCalledWith(
      url + 'file/',
      expect.objectContaining({ method: 'PROPFIND', redirect: 'error' })
    );
    const next = setup(404, '', url, undefined, true);
    await next.client.putContent(attachment);
    expect(next.requests.map((r) => r.method)).toEqual(['propfind', 'mkcol', 'mkcol', 'put']);
    expect(nativeUploadFile).toHaveBeenCalledTimes(1);
  });

  it('慢请求超时显示超时错误，从失败时开始保护目录', async () => {
    const url = baseURL + 'timeout/';
    const now = jest.spyOn(Date, 'now').mockReturnValue(1000);
    const { client } = setup(204, '', url, undefined, true);
    jest.useFakeTimers({ doNotFake: ['Date'] });
    try {
      jest.mocked(fetch).mockImplementationOnce(async (_, init) => {
        jest.advanceTimersByTime(30000);
        expect(init?.signal?.aborted).toBe(true);
        now.mockReturnValue(31000);
        throw new Error('Fetch request has been canceled');
      });
      await expect(client.putClipboard(text)).rejects.toMatchObject({ name: 'TimeoutError' });
      now.mockReturnValue(62000);
      await expect(setup(207, '', url).client.putClipboard(text)).rejects.toThrow();
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([502, 202])('删除返回 %i 后保留短期保护，超时可再次清理并上传', async (status) => {
    const url = baseURL + 'recover/';
    const now = jest.spyOn(Date, 'now').mockReturnValue(1000);
    await expect(
      setup(status, '', url, undefined, true).client.putClipboard(text)
    ).rejects.toThrow();
    await expect(setup(207, '', url).client.putClipboard(text)).rejects.toThrow();
    now.mockReturnValue(62000);
    const next = setup(204, '', url, undefined, true, 'user', 403);
    await next.client.putClipboard(text);
    expect(next.requests.map((r) => r.method)).toEqual(['mkcol', 'delete', 'mkcol', 'put']);
  });

  it('切换账号时撤销等待清理的短信推送', async () => {
    const { client, requests } = setup(204, '', baseURL, undefined, true);
    jest.mocked(nativeUploadFile).mockImplementationOnce(async () => {
      const queued = client.putClipboard(text);
      client.dispose();
      await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
    });
    await expect(client.putContent(attachment)).rejects.toMatchObject({ name: 'AbortError' });
    expect(requests.filter((r) => r.method === 'delete')).toHaveLength(1);
  });

  it('本地附件丢失时不清理', async () => {
    const { client, requests } = setup(204, '', baseURL, undefined, true);
    jest.mocked(File).mockImplementationOnce(() => ({ exists: false }) as File);
    await expect(client.putContent(attachment)).rejects.toThrow();
    expect(requests).toHaveLength(0);
  });

  it.each(['?user=1', '#shared'])('地址带 %s 时不能把 DELETE 发到工作目录', async (suffix) => {
    const { client, requests } = setup(204, '', baseURL + suffix, undefined, true);
    await expect(client.putClipboard(text)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    expect(requests.some((r) => r.method === 'delete')).toBe(false);
  });
});
