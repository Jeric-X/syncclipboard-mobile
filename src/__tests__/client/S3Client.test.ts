import { URL as ExpoURL } from 'expo/src/winter/url';
import axios, { type InternalAxiosRequestConfig } from 'axios';
import { nativeDownloadFile, nativeUploadFile } from 'native-util';
import { S3Client, type S3ClientConfig } from '@/api/clients/S3Client';

jest.mock('native-util', () => ({
  nativeDownloadFile: jest.fn(),
  nativeUploadFile: jest.fn(),
  nativeCalculateFileMD5Base64: jest.fn().mockResolvedValue('file-md5'),
  nativeCalculateStringMD5Base64: jest.fn().mockReturnValue('string-md5'),
}));

const fileName = "a #?%2F+!'()*~.txt";
const attachment = {
  type: 'File' as const,
  text: fileName,
  fileName,
  fileUri: 'file:///local.txt',
  hasData: true,
  profileHash: 'ABC',
  transferDataHash: 'D'.repeat(64),
};

function setup(
  config: Partial<S3ClientConfig>,
  markerStatus = 200,
  firstGetStatus = 200,
  replies: (string | [number, string])[] = []
) {
  const requests: InternalAxiosRequestConfig[] = [];
  const create = axios.create.bind(axios);
  jest.spyOn(axios, 'create').mockImplementationOnce((options) =>
    create({
      ...options,
      adapter: async (request) => {
        requests.push(request);
        let status = request.method === 'head' ? markerStatus : 200;
        if (request.method === 'get' && requests.length === 1) {
          status = firstGetStatus;
        }
        const reply = replies.shift();
        if (Array.isArray(reply)) {
          status = reply[0];
        }
        const data =
          (Array.isArray(reply) ? reply[1] : reply) ??
          JSON.stringify({ type: 'Text', text: 'hello', hasData: false });
        const response = { config: request, status, data, headers: {}, statusText: '' };
        if (status >= 400) {
          throw new axios.AxiosError('HTTP error', undefined, request, undefined, response);
        }
        return response;
      },
    })
  );
  const client = new S3Client({
    serviceURL: 'https://storage.test:9000/s3%20path/',
    bucketName: 'demo',
    accessKeyId: 'test',
    secretAccessKey: 'test',
    ...config,
  });
  return { client, requests };
}

const originalURL = global.URL;

afterEach(() => {
  global.URL = originalURL;
  jest.restoreAllMocks();
  jest.clearAllMocks();
  jest.useRealTimers();
});

it.each([
  [true, 'https://storage.test:9000/s3%20path/demo'],
  [false, 'https://demo.storage.test:9000/s3%20path'],
] as const)('与桌面 SDK 使用相同的路径和对象名（路径寻址 %s）', async (forcePathStyle, base) => {
  const { client, requests } = setup({ forcePathStyle, objectPrefix: '\\中//abc\\' }, 404);
  await client.testConnection();
  await client.putContent(attachment);
  await client.getClipboard();
  const prefix = base + '/%E4%B8%AD//abc';
  expect(requests.map((r) => [r.method, axios.getUri(r)])).toEqual([
    ['get', base + '/?list-type=2&max-keys=1&prefix=%E4%B8%AD%2F%2Fabc'],
    ['head', prefix + '/file/'],
    ['put', prefix + '/file/'],
    ['put', prefix + '/SyncClipboard.json'],
    ['get', prefix + '/SyncClipboard.json'],
  ]);
  expect(JSON.parse(requests[3].data)).toMatchObject({
    dataName: fileName,
    hash: attachment.profileHash,
    transferDataHash: attachment.transferDataHash,
  });
  const url = prefix + '/file/a%20%23%3F%252F%2B%21%27%28%29%2A~.txt';
  expect(jest.mocked(nativeUploadFile).mock.calls[0][0]).toBe(url);
  await client.downloadFile(fileName, 'file:///download.txt');
  expect(jest.mocked(nativeDownloadFile).mock.calls[0][0]).toBe(url);
});

it('按桌面 SDK 规则对端点子路径和含空路径段的对象名签名', async () => {
  jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00Z'));
  const { client } = setup({ forcePathStyle: true, objectPrefix: '中//abc' });
  await client.downloadFile(fileName, 'file:///download.txt');
  // 桌面 AWSSDK.S3 3.7.414 发送 /s3%20path，签名使用 /s3%2520path。对象名仅编码一次。
  expect(jest.mocked(nativeDownloadFile).mock.calls[0][1].Authorization).toContain(
    'Signature=70148872cde02c260a6205352a821537bd335811220733723fbb87fd0e9b297e'
  );
});

it('使用 Expo URL 对中文端点子路径和含字面量 %2F 的对象签名', async () => {
  global.URL = ExpoURL;
  jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00Z'));
  const { client } = setup({
    serviceURL: 'https://storage.test:9000/中 介/%25/%2F/',
    forcePathStyle: true,
    objectPrefix: '目录 %2F',
  });
  await client.downloadFile('文 +%.txt', 'file:///download.txt');

  const [url, headers] = jest.mocked(nativeDownloadFile).mock.calls[0];
  expect(url).toBe(
    'https://storage.test:9000/%E4%B8%AD%20%E4%BB%8B/%25/%2F/demo/' +
      '%E7%9B%AE%E5%BD%95%20%252F/file/%E6%96%87%20%2B%25.txt'
  );
  // 独立计算的 SigV4 向量。端点已有转义再次编码，对象路径仅编码一次。
  expect(headers.Authorization).toContain(
    'Signature=e9e0c45fd041c7a3fa9bb012b5ae71b89208c7536b77ae475fe67f92067da273'
  );
});

it.each([
  ['https://127.0.0.1:9000', 'demo', 'https://127.0.0.1:9000/demo'],
  ['http://127.0.0.1:9000', 'test.bucket', 'http://127.0.0.1:9000/test.bucket'],
  ['https://[::1]:9000', 'demo', 'https://[::1]:9000/demo'],
  ['https://storage.test', 'test.bucket', 'https://storage.test/test.bucket'],
  ['http://storage.test', 'test.bucket', 'http://test.bucket.storage.test'],
  ['https://storage.test', 'old_bucket', 'https://storage.test/old_bucket'],
])('自动寻址 %s %s 保留桶根目录', async (serviceURL, bucketName, base) => {
  const { client, requests } = setup({ serviceURL, bucketName, objectPrefix: '' });
  await client.testConnection();
  await client.getClipboard();
  expect(requests.map((r) => new URL(axios.getUri(r)).href)).toEqual([
    base + '/?list-type=2&max-keys=1&prefix=',
    base + '/SyncClipboard.json',
  ]);
});

it('目录探测无权限时不覆盖已有标记', async () => {
  const { client, requests } = setup({}, 403);
  await client.putContent(attachment);
  expect(requests.map((r) => r.method)).toEqual(['head', 'put']);
  expect(axios.getUri(requests[1])).toMatch(/\/SyncClipboard\.json$/);
});

it('目录探测取消后跳过附件，重新上传时使用同一目标', async () => {
  const { client, requests } = setup({ objectPrefix: 'syncclipboard' });
  const controller = new AbortController();
  controller.abort();
  await expect(client.putContent(attachment, { signal: controller.signal })).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(requests).toHaveLength(0);
  expect(nativeUploadFile).not.toHaveBeenCalled();
  await client.putContent(attachment);
  expect(requests.map((r) => r.method)).toEqual(['head', 'put']);
  expect(nativeUploadFile).toHaveBeenCalledTimes(1);
});

it.each([
  ['us-east-1', 'demo.s3.amazonaws.com'],
  ['eu-west-1', 'demo.s3.eu-west-1.amazonaws.com'],
  ['cn-north-1', 'demo.s3.cn-north-1.amazonaws.com.cn'],
  ['cn-northwest-1', 'demo.s3.cn-northwest-1.amazonaws.com.cn'],
])('未指定端点时使用桌面 SDK 的 %s 域名', async (region, host) => {
  const { client, requests } = setup({ serviceURL: undefined, region });
  await client.getClipboard();
  expect(axios.getUri(requests[0])).toBe(`https://${host}/SyncClipboard.json`);
});

it('请求 URL 保留桌面 SDK 的端点字面路径和已有转义', async () => {
  const { client, requests } = setup({ serviceURL: 'https://storage.test/a+b%20c/%2F' });
  await client.getClipboard();
  expect(axios.getUri(requests[0])).toBe(
    'https://demo.storage.test/a+b%20c/%2F/SyncClipboard.json'
  );
});

it('桌面列举前缀被拒绝时仍可测试只授权目录的账号', async () => {
  const { client, requests } = setup({ objectPrefix: 'team/clip' }, 200, 403);
  await client.testConnection();
  expect(requests.map((r) => new URL(axios.getUri(r)).searchParams.get('prefix'))).toEqual([
    'team/clip',
    'team/clip/',
  ]);
});

const textProfile = { type: 'Text' as const, text: 'hello', hasData: false };
const cleanup = { deletePreviousFilesOnPush: true };
const emptyResult = '<DeleteResult/>';
function listing(keys: string[], next = '') {
  const contents = keys.map((key) => '<Contents><Key>' + key + '</Key></Contents>').join('');
  return (
    '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>demo</Name>' +
    contents +
    '<IsTruncated>' +
    Boolean(next) +
    '</IsTruncated><NextContinuationToken>' +
    next +
    '</NextContinuationToken></ListBucketResult>'
  );
}

it('按页清空当前桶和前缀下的 file/，再上传同名附件，发布配置时不再清理', async () => {
  const { client, requests } = setup(
    { ...cleanup, forcePathStyle: true, objectPrefix: '\\中\\' },
    404,
    200,
    [
      listing(['中/file/', '中/file/sub/a&amp;b&lt;c'], 'a+/='),
      emptyResult,
      listing(['中/file/' + fileName]),
      emptyResult,
    ]
  );
  jest.mocked(nativeUploadFile).mockImplementationOnce(async () => {
    expect(requests.map((r) => r.method)).toEqual(['get', 'post', 'get', 'post', 'head', 'put']);
  });
  await client.putContent(attachment);
  expect(nativeUploadFile).toHaveBeenCalledTimes(1);
  const base = 'https://storage.test:9000/s3%20path/demo/';
  const query = 'list-type=2&max-keys=1000&prefix=%E4%B8%AD%2Ffile%2F';
  expect(requests.map((r) => axios.getUri(r).slice(base.length))).toEqual([
    '?' + query,
    '?delete=',
    '?continuation-token=a%2B%2F%3D&' + query,
    '?delete=',
    '%E4%B8%AD/file/',
    '%E4%B8%AD/file/',
    '%E4%B8%AD/SyncClipboard.json',
  ]);
  expect(requests.every((r) => axios.getUri(r).startsWith(base))).toBe(true);
  expect(requests[1].headers['Content-MD5']).toBe('string-md5');
  expect(requests[1].data).toContain('<Key>中/file/</Key>');
  expect(requests[1].data).toContain('<Key>中/file/sub/a&amp;b&lt;c</Key>');
  expect(requests[3].data).toContain('<Key>中/file/' + fileName + '</Key>');
});

it('旧账号默认关闭，开启后直接推送文本也清理，空目录不删除也不创建', async () => {
  const { client, requests } = setup({}, 200, 200, ['', listing([])]);
  await client.putClipboard(textProfile);
  client.setDeletePreviousFilesOnPush(true);
  await client.putClipboard(textProfile);
  client.setDeletePreviousFilesOnPush(false);
  await client.putContent({ ...textProfile, profileHash: 'ABC' });
  expect(requests.map((r) => r.method)).toEqual(['put', 'get', 'put', 'put']);
  expect(axios.getUri(requests[1])).toBe(
    'https://demo.storage.test:9000/s3%20path/?list-type=2&max-keys=1000&prefix=file%2F'
  );
});

it('批量删除提示缺少 Content-MD5 时按原始对象名逐个删除', async () => {
  const { client, requests } = setup(cleanup, 200, 200, [
    listing(['file/a #?%2F+']),
    [
      400,
      '<Error><Message>Missing required header for this request: Content-MD5</Message></Error>',
    ],
  ]);
  await client.putClipboard(textProfile);
  expect(requests.map((r) => r.method)).toEqual(['get', 'post', 'delete', 'put']);
  expect(axios.getUri(requests[2])).toMatch(/\/file\/a%20%23%3F%252F%2B$/);
});

it.each([
  [listing(['file/old', 'file-other/old']), 1],
  [listing(['file/old']).replace('demo', 'other'), 1],
  [listing(['file/old']), 2],
] as const)('拒绝越界列表或 HTTP 200 中的删除错误，停止推送 %#', async (page, count) => {
  const { client, requests } = setup(cleanup, 200, 200, [
    page,
    '<DeleteResult><Error><Code>AccessDenied</Code></Error></DeleteResult>',
  ]);
  await expect(client.putContent(attachment)).rejects.toThrow();
  expect(requests).toHaveLength(count);
  expect(nativeUploadFile).not.toHaveBeenCalled();
});

it('仅对服务端标注 URL 编码的对象名解码一次', async () => {
  const page = listing(['file%2Fa%252Fb%2B%26']).replace(
    '<Name>',
    '<EncodingType>url</EncodingType><Prefix>file%2F</Prefix><Name>'
  );
  const { client, requests } = setup(cleanup, 200, 200, [page, emptyResult]);
  await client.putClipboard(textProfile);
  expect(requests[1].data).toContain('<Key>file/a%2Fb+&amp;</Key>');
});

it('附件缺少本地路径时不清理远端', async () => {
  const { client, requests } = setup(cleanup);
  await expect(client.putContent({ ...attachment, fileUri: undefined })).rejects.toThrow();
  expect(requests).toHaveLength(0);
});
