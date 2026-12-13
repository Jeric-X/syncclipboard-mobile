import axios, { type InternalAxiosRequestConfig } from 'axios';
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

function setup(
  status: number,
  data = '',
  url = baseURL,
  responseURL?: string,
  deletePreviousFilesOnPush = false,
  probeStatus = 404
) {
  const requests: InternalAxiosRequestConfig[] = [];
  class TestClient extends WebDAVClient {
    constructor() {
      super({ baseURL: url, username: 'user', password: 'password', deletePreviousFilesOnPush });
      this.client.defaults.adapter = async (config) => {
        requests.push(config);
        const cleanupResponses: Record<string, number> = { mkcol: 201, propfind: probeStatus };
        const fallback = deletePreviousFilesOnPush
          ? cleanupResponses[config.method ?? '']
          : undefined;
        const code = config.method === 'put' ? 201 : (fallback ?? status);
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
        undefined,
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

  it.each([204, 404])('短文本删除目录返回 %i，目录不存在时重建再发布', async (status) => {
    const { client, requests } = setup(status, '', baseURL, undefined, true);
    await client.putClipboard(text);
    expect(requests.map((r) => [r.method, axios.getUri(r)])).toEqual([
      ['mkcol', baseURL],
      ['delete', baseURL + 'file/'],
      ['propfind', baseURL + 'file/'],
      ['mkcol', baseURL + 'file'],
      ['put', baseURL + 'SyncClipboard.json'],
    ]);
    expect(requests[1].headers.get('Authorization')).toBe('Basic dXNlcjpwYXNzd29yZA==');
  });

  it.each([202, 403])(
    '删除返回 %i 但目录仍在时直接上传附件，发布记录时不再清理',
    async (status) => {
      const { client, requests } = setup(status, '', baseURL, undefined, true, 207);
      jest.mocked(nativeUploadFile).mockImplementationOnce(async () => {
        expect(requests.map((r) => r.method)).toEqual(['mkcol', 'delete', 'propfind']);
      });
      await client.putContent(attachment);
      expect(nativeUploadFile).toHaveBeenCalledTimes(1);
      expect(requests.map((r) => r.method)).toEqual(['mkcol', 'delete', 'propfind', 'put']);
    }
  );

  it('查询目录失败则停止推送', async () => {
    const { client, requests } = setup(204, '', baseURL, undefined, true, 403);
    await expect(client.putContent(attachment)).rejects.toThrow();
    expect(nativeUploadFile).not.toHaveBeenCalled();
    expect(requests.map((r) => r.method)).toEqual(['mkcol', 'delete', 'propfind']);
  });

  it('无法构造认证头时禁止匿名删除', async () => {
    const { client, requests } = setup(204, '', baseURL, undefined, true);
    jest.spyOn(global, 'btoa').mockImplementation(() => {
      throw new Error('Invalid credentials');
    });
    await expect(client.putClipboard(text)).rejects.toThrow('Invalid credentials');
    expect(requests.some((r) => r.method === 'delete')).toBe(false);
  });

  it.each(['a?b#c', 'a%3Fb%23c'])('目录 %s 中的问号和井号只转义一次', async (dir) => {
    const { client, requests } = setup(204, '', baseURL + dir + '/nested/', undefined, true);
    const target = baseURL + 'a%3Fb%23c/nested/';
    await client.putContent(attachment);
    expect(requests.map((r) => axios.getUri(r))).toEqual([
      target,
      target + 'file/',
      target + 'file/',
      target + 'file',
      target + 'SyncClipboard.json',
    ]);
    expect(jest.mocked(nativeUploadFile).mock.calls[0][0]).toBe(
      target + 'file/' + encodeURIComponent(attachment.text)
    );
  });

  it('关闭清理时连接测试也使用转义后的目录', async () => {
    const path = '/team/clip/a%23b%3Fc/';
    const xml = multistatus('<d:collection/>', 200, path);
    const { client, requests } = setup(207, xml, baseURL + 'a#b?c/');
    await client.testConnection();
    expect(axios.getUri(requests[0])).toBe('https://dav.example.com' + path);
  });
});
