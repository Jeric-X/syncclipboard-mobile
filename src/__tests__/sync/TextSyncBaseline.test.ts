import AsyncStorage from '@react-native-async-storage/async-storage';
import { TextSyncBaseline, textFingerprint } from '@/services/sync/TextSyncBaseline';

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
  removeItem: jest.fn(),
}));

let stored: string | null;
const server = {
  id: 'one',
  type: 's3',
  url: 'https://test.example',
  username: 'user',
  password: 'password',
  bucketName: 'bucket',
} as const;
const text = { type: 'Text', text: 'private', profileHash: 'H', hasData: false } as const;
const original = { local: 'X', remote: 'Y' };

beforeEach(() => {
  stored = null;
  jest.mocked(AsyncStorage.getItem).mockImplementation(async () => stored);
  jest.mocked(AsyncStorage.setItem).mockImplementation(async (_, value) => {
    stored = value;
  });
  jest.mocked(AsyncStorage.removeItem).mockImplementation(async () => {
    stored = null;
  });
});

it('重启仅恢复当前目标的指纹，改名保留，切回不恢复', async () => {
  const first = new TextSyncBaseline();
  first.select(server);
  await first.confirm(original);
  const next = new TextSyncBaseline();
  next.select({ ...server, name: 'Home' });
  expect(await next.read()).toEqual(original);
  next.select({ ...server, objectPrefix: 'other' });
  next.select(server);
  expect(await next.read()).toBeNull();
});

it('成功同步确认两侧，分享只更新远端，失败保留基准', async () => {
  const baseline = new TextSyncBaseline();
  baseline.select(server);
  await baseline.confirm(original);
  const valid = baseline.checkpoint();
  await baseline.write(
    async () => text,
    () => text,
    undefined,
    'share'
  );
  expect(valid()).toBe(false);
  await expect(
    baseline.write(
      async () => {
        throw new Error('offline');
      },
      () => text
    )
  ).rejects.toThrow('offline');
  expect(await baseline.read()).toEqual({ local: 'X', remote: 'H' });
  await baseline.write(
    async () => text,
    (result) => result
  );
  expect(await baseline.read()).toEqual({ local: 'H', remote: 'H' });
  for (const value of ['user', 'password', 'private', 'test.example']) {
    expect(stored).not.toContain(value);
  }
});

it('后台上传过程中打开的窗口，上传完成后也不能使用旧快照', async () => {
  const baseline = new TextSyncBaseline();
  baseline.select(server);
  const upload = baseline.write(
    async () => text,
    (value) => value
  );
  const window = baseline.checkpoint();
  expect(window()).toBe(false);
  await upload;
  expect(window()).toBe(false);
  expect(baseline.checkpoint()()).toBe(true);
});

it('非文本上传使旧的文本基准失效', async () => {
  const baseline = new TextSyncBaseline();
  baseline.select(server);
  await baseline.confirm(original);
  baseline.remoteReplaced();
  expect(await baseline.read()).toBeNull();
});

it('切走再切回也不接受旧操作的结果', async () => {
  const baseline = new TextSyncBaseline();
  baseline.select(server);
  await baseline.write(
    async () => {
      baseline.select({ ...server, username: 'other' });
      baseline.select(server);
      return text;
    },
    (result) => result
  );
  expect(await baseline.read()).toBeNull();
});

it('不以空值或附件预览作为指纹', async () => {
  expect(await textFingerprint(null)).toBeNull();
  expect(await textFingerprint({ ...text, text: '' })).toBeNull();
  expect(await textFingerprint({ ...text, hasData: true, profileHash: undefined })).toBeNull();
});

it('等待期间反向写入成功，跳过已经过期的远端复制', async () => {
  const baseline = new TextSyncBaseline();
  baseline.select(server);
  const validRemote = baseline.remoteCheckpoint();
  const upload = baseline.write(
    async () => text,
    (result) => result
  );
  const copy = jest.fn(async () => text);
  const queued = baseline.write(copy, (result) => result, undefined, 'local');
  await expect(queued).rejects.toHaveProperty('name', 'AbortError');
  await upload;
  expect(validRemote()).toBe(false);
  expect(copy).not.toHaveBeenCalled();
  expect(await baseline.read()).toEqual({ local: 'H', remote: 'H' });
});

it('上传响应前已收到后续推送，确认仍是最新内容时保留复制', async () => {
  const baseline = new TextSyncBaseline();
  baseline.select(server);
  baseline.verifyRemote = jest.fn(async () => true);
  const upload = baseline.write(
    async () => text,
    (result) => result
  );
  const next = { ...text, profileHash: 'next' };
  const queued = baseline.write(
    async () => next,
    (result) => result,
    undefined,
    'local',
    next
  );
  await Promise.all([upload, queued]);
  expect(await baseline.read()).toEqual({ local: 'next', remote: 'next' });
});
