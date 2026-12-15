import { URL as ExpoURL } from 'expo/src/winter/url';
import axios, { type InternalAxiosRequestConfig } from 'axios';
import { File } from 'expo-file-system';
import { nativeCalculateFileHash, nativeUploadFile } from 'native-util';
import { WebDAVClient } from '@/api/clients/WebDAVClient';
import type { ClipboardContent } from '@/types/clipboard';

jest.mock('native-util', () => ({
  nativeCalculateFileHash: jest.fn().mockResolvedValue('A'.repeat(64)),
  nativeUploadFile: jest.fn(),
}));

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
  probeStatus = 404,
  createStatus = 201
) {
  const requests: InternalAxiosRequestConfig[] = [];
  const headers: Record<string, string | string[]> = {};
  class TestClient extends WebDAVClient {
    constructor() {
      super({ baseURL: url, username: 'user', password: 'password', deletePreviousFilesOnPush });
      this.client.defaults.adapter = async (config) => {
        requests.push(config);
        let code = status;
        if (config.method === 'put') {
          code = 201;
        } else if (config.method === 'propfind' && config.url === '/file/') {
          code = probeStatus;
        } else if (config.url === '/file') {
          code = createStatus;
        }
        const response = {
          config,
          request: { responseURL },
          status: code,
          data,
          headers,
          statusText: '',
        };
        if (!config.validateStatus?.(code)) {
          throw new axios.AxiosError('HTTP error', undefined, config, undefined, response);
        }
        return response;
      };
    }
  }
  return { client: new TestClient(), requests, headers };
}

beforeEach(() => {
  jest.mocked(File).mockImplementation(() => ({ exists: true }) as File);
});

const originalURL = global.URL;

afterEach(() => {
  global.URL = originalURL;
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it('服务器版本只采用非空字符串响应头', async () => {
  const { client, headers } = setup(200);
  await expect(client.getVersion()).resolves.toBe('Unknown WebDAV Server');
  headers.server = '';
  await expect(client.getVersion()).resolves.toBe('Unknown WebDAV Server');
  headers.server = 'DAV/1.0';
  await expect(client.getVersion()).resolves.toBe('DAV/1.0');
  headers.server = ['DAV/1.0'];
  await expect(client.getVersion()).resolves.toBe('Unknown WebDAV Server');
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

  it('缺少最终响应地址时按实际请求目录解析 ./', async () => {
    global.URL = ExpoURL;
    const xml = multistatus('<d:collection/>', 200, './');
    await setup(207, xml).client.testConnection();
  });

  it('最终响应地址为空时拒绝与工作目录同名的子目录', async () => {
    global.URL = ExpoURL;
    const xml = multistatus('<d:collection/>', 200, 'clip/');
    await expect(setup(207, xml, baseURL, '').client.testConnection()).rejects.toThrow(
      'Expected a WebDAV directory'
    );
  });

  it('重定向后匹配最终请求地址的目录', async () => {
    const xml = multistatus('<d:collection/>', 200, '/storage/user/');
    await setup(207, xml, baseURL, 'https://dav.example.com/storage/user/').client.testConnection();
  });

  it('按重定向后的目录解析相对 href，区分转义斜杠和字面量 %2F', async () => {
    global.URL = ExpoURL;
    const target = 'https://dav.example.com/storage/%E4%B8%AD%20%25%252F/';
    const xml = multistatus('<d:collection/>', 200, '../中 %25%252F/');
    await setup(207, xml, baseURL, target).client.testConnection();

    const other = xml.replace('%252F', '%2F');
    await expect(setup(207, other, baseURL, target).client.testConnection()).rejects.toThrow();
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
    '工作目录 MKCOL 返回 %i 时记录警告，缺少 file/ 则先创建再上传',
    async (status) => {
      const { client, requests } = setup(status);
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      jest.mocked(nativeUploadFile).mockImplementationOnce(async () => {
        expect(requests.map((r) => [r.method, axios.getUri(r)])).toEqual([
          ['mkcol', baseURL],
          ['propfind', baseURL + 'file/'],
          ['mkcol', baseURL + 'file'],
        ]);
      });
      await client.putContent(attachment);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(nativeUploadFile).toHaveBeenCalledWith(
        baseURL + 'file/' + encodeURIComponent(attachment.text),
        expect.objectContaining({ Authorization: 'Basic dXNlcjpwYXNzd29yZA==' }),
        attachment.fileUri,
        undefined,
        undefined
      );
      expect(requests).toHaveLength(4);
      expect(axios.getUri(requests[3])).toBe(baseURL + 'SyncClipboard.json');
      expect(JSON.parse(requests[3].data)).toMatchObject({
        hash: attachment.profileHash,
        transferDataHash: 'A'.repeat(64),
        dataName: attachment.fileName,
        hasData: true,
      });
    }
  );

  it('文件组按上传的 ZIP 计算摘要，保留文件组身份和原始大小', async () => {
    const { client, requests } = setup(201);
    const { signal } = new AbortController();
    const group = {
      ...attachment,
      type: 'Group' as const,
      fileName: 'group.zip',
      fileUri: 'file:///cache/group.zip',
      fileSize: 123,
      localClipboardHash: attachment.profileHash,
      transferDataHash: 'B'.repeat(64),
    };
    await client.putContent(group, { signal });
    expect(nativeCalculateFileHash).toHaveBeenCalledWith(group.fileUri, signal, undefined);
    expect(jest.mocked(nativeUploadFile).mock.calls[0][2]).toBe(group.fileUri);
    expect(JSON.parse(requests.at(-1)!.data)).toMatchObject({
      hash: group.profileHash,
      size: group.fileSize,
      transferDataHash: 'A'.repeat(64),
    });
  });

  it('计算附件摘要期间取消时不上传文件或发布记录', async () => {
    const { client, requests } = setup(201);
    const controller = new AbortController();
    jest.mocked(nativeCalculateFileHash).mockImplementationOnce(async () => {
      controller.abort();
      return 'A'.repeat(64);
    });
    await expect(
      client.putContent(attachment, { signal: controller.signal })
    ).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(nativeUploadFile).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
  });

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

  it.each([204, 404])('短文本删除目录返回 %i，直接发布且不重建 file/', async (status) => {
    const { client, requests } = setup(status, '', baseURL, undefined, true);
    await client.putClipboard(text);
    expect(requests.map((r) => [r.method, axios.getUri(r)])).toEqual([
      ['mkcol', baseURL],
      ['delete', baseURL + 'file/'],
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

  it('清理关闭时目录已存在则直接上传，不重复创建', async () => {
    const { client, requests } = setup(405, '', baseURL, undefined, false, 207);
    await client.putContent(attachment);
    expect(requests.map((r) => r.method)).toEqual(['mkcol', 'propfind', 'put']);
    expect(nativeUploadFile).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])('清理为 %s 时查询或创建目录失败均停止上传', async (enabled) => {
    for (const [probe, create] of [
      [403, 201],
      [404, 500],
    ]) {
      const { client, requests } = setup(204, '', baseURL, undefined, enabled, probe, create);
      await expect(client.putContent(attachment)).rejects.toThrow();
      expect(nativeUploadFile).not.toHaveBeenCalled();
      expect(requests.some((r) => r.method === 'put')).toBe(false);
    }
  });

  it('无法构造认证头时禁止匿名删除', async () => {
    const { client, requests } = setup(204, '', baseURL, undefined, true);
    jest.spyOn(global, 'btoa').mockImplementation(() => {
      throw new Error('Invalid credentials');
    });
    await expect(client.putClipboard(text)).rejects.toThrow('Invalid credentials');
    expect(requests.some((r) => r.method === 'delete')).toBe(false);
  });
});

describe('WebDAV 工作目录地址', () => {
  it.each(['?', '#', '%3F', '%3f', '%23'])('拒绝含 %s 的路径，不受清理开关影响', (character) => {
    const url = baseURL + 'a' + character + 'b/nested/';
    for (const enabled of [true, false]) {
      expect(() => setup(204, '', url, undefined, enabled)).toThrow('WebDAV');
    }
    const { client } = setup(204);
    expect(() => client.setBaseURL(url)).toThrow('WebDAV');
    expect(client.getBaseURL()).toBe(baseURL.slice(0, -1));
  });

  it('允许中文、空格和普通百分号编码', () => {
    const url = baseURL + '同步 文件%20A';
    expect(setup(204, '', url).client.getBaseURL()).toBe(url);
  });
});
