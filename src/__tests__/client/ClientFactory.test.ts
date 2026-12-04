import type { ISyncClipboardAPI } from '@/api/clients/APIClient';
import { WebDAVClient } from '@/api/clients/WebDAVClient';
import { configService } from '@/services/ConfigService';
import {
  createClientFromConfig,
  getAPIClient,
  subscribeActiveClientChange,
} from '@/services/ClientFactory';
import type { ServerConfig } from '@/types/api';

jest.mock('expo-application', () => ({ nativeApplicationVersion: '1.0.0' }));
jest.mock('@/utils/index', () => ({ isTextInvalid: jest.fn() }));

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
}));

const serverA: ServerConfig = { id: 'a', type: 'webdav', url: 'https://example.org' };
const serverB: ServerConfig = { ...serverA, id: 'b' };

async function configure(servers: ServerConfig[], activeServerIndex: number) {
  await configService.importConfig(JSON.stringify({ servers, activeServerIndex }));
}

test('订阅者在回调中重新订阅只会在下次切服时再次收到通知', async () => {
  await configure([serverA, serverB], 0);
  let count = 0;
  function listener() {
    count++;
    if (count === 1) {
      unsubscribe();
      unsubscribe = subscribeActiveClientChange(listener);
    }
  }
  let unsubscribe = subscribeActiveClientChange(listener);
  try {
    await configService.setActiveServerById('b');
    expect(count).toBe(1);
    await configService.setActiveServerById('a');
    expect(count).toBe(2);
  } finally {
    unsubscribe();
  }
});

test('首次选择、连续切服和取消选择按提交顺序通知，回调能读取当次的新实例', async () => {
  await configure([serverA, serverB], -1);
  const changes: (ISyncClipboardAPI | null)[] = [];
  const reads: Promise<ISyncClipboardAPI | null>[] = [];
  const unsubscribe = subscribeActiveClientChange((client) => {
    changes.push(client);
    reads.push(getAPIClient().catch(() => null));
  });
  try {
    await Promise.all(
      ['a', 'b', 'b', 'a', null].map((id) => configService.setActiveServerById(id))
    );
    expect(changes).toHaveLength(4);
    const [firstA, b, secondA, deselected] = changes;
    expect(firstA).toBeInstanceOf(WebDAVClient);
    expect(b).toBeInstanceOf(WebDAVClient);
    expect(secondA).toBeInstanceOf(WebDAVClient);
    expect(new Set([firstA, b, secondA]).size).toBe(3);
    expect(deselected).toBeNull();
    const observed = await Promise.all(reads);
    observed.forEach((client, index) => expect(client).toBe(changes[index]));
    await expect(getAPIClient()).rejects.toThrow('No active server configured');
  } finally {
    unsubscribe();
  }
  await configService.setActiveServerById('a');
  expect(changes).toHaveLength(4);
});

test('连接参数变更时先通知再释放旧实例，无关设置和测试连接保留活动实例', async () => {
  await configure([serverA, serverB], 0);
  const previous = await getAPIClient();
  const dispose = jest.fn();
  Object.assign(previous, { dispose });
  const changed = jest.fn();
  const unsubscribe = subscribeActiveClientChange(changed);
  try {
    await configService.updateServer(0, { name: 'renamed' });
    await configService.updateServer(1, { url: 'https://b.example' });
    const probe = createClientFromConfig(serverB);
    expect(probe).not.toBe(previous);
    expect(await getAPIClient()).toBe(previous);
    expect(changed).not.toHaveBeenCalled();
    await configService.updateServer(0, { password: 'new password', username: 'user' });
    const current = await getAPIClient();
    expect(current).not.toBe(previous);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed.mock.calls[0][0]).toBe(current);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(changed.mock.invocationCallOrder[0]).toBeLessThan(dispose.mock.invocationCallOrder[0]);
    await configService.updateServer(0, { url: 'https://new.example' });
    expect(await getAPIClient()).not.toBe(current);
    expect(changed).toHaveBeenCalledTimes(2);
  } finally {
    unsubscribe();
  }
});

test('无效的连接配置使旧客户端失效，修正配置后可以再次读取', async () => {
  await configure([serverA], 0);
  const previous = await getAPIClient();
  const changed = jest.fn();
  const unsubscribe = subscribeActiveClientChange(changed);
  try {
    await configService.updateServer(0, { url: '' });
    await expect(getAPIClient()).rejects.toThrow('Server URL is required');
    expect(changed).toHaveBeenCalledWith(null);
    await configService.updateServer(0, { url: serverA.url });
    expect(await getAPIClient()).not.toBe(previous);
    expect(changed).toHaveBeenCalledTimes(2);
  } finally {
    unsubscribe();
  }
});

test('修改 S3 存储桶、区域、前缀或寻址方式都会替换实例', async () => {
  await configure(
    [
      {
        id: 's3',
        type: 's3',
        url: '',
        username: 'key',
        password: 'secret',
        bucketName: 'first',
      },
    ],
    0
  );
  const changed = jest.fn();
  const unsubscribe = subscribeActiveClientChange(changed);
  try {
    let previous = await getAPIClient();
    for (const update of [
      { bucketName: 'second' },
      { region: 'us-west-2' },
      { objectPrefix: 'new' },
      { forcePathStyle: true },
    ]) {
      await configService.updateServer(0, update);
      const current = await getAPIClient();
      expect(current).not.toBe(previous);
      expect(changed).toHaveBeenLastCalledWith(current);
      previous = current;
    }
    expect(changed).toHaveBeenCalledTimes(4);
  } finally {
    unsubscribe();
  }
});
