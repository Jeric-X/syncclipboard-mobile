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
};

function setup(config: Partial<S3ClientConfig>, markerStatus = 200, firstGetStatus = 200) {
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
        const data = JSON.stringify({ type: 'Text', text: 'hello', hasData: false });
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

afterEach(() => {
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
  expect(JSON.parse(requests[3].data).dataName).toBe(fileName);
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
