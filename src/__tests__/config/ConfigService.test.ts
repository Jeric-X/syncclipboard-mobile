import AsyncStorage from '@react-native-async-storage/async-storage';
import { configService } from '@/services/ConfigService';

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
}));

test('配置已保存时，切服订阅者抛错仍会通知其余订阅者', async () => {
  await configService.addServer({ id: 'a', type: 'webdav', url: 'https://a.example' });
  await configService.addServer({ id: 'b', type: 'webdav', url: 'https://b.example' });
  const unsubscribe = configService.subscribeActiveServerChange(() => {
    throw new Error('listener failed');
  });
  const changed = jest.fn();
  const unsubscribeChange = configService.subscribeActiveServerChange(changed);
  try {
    const config = await configService.setActiveServerById('b');
    expect(config.servers[config.activeServerIndex].id).toBe('b');
    expect(changed).toHaveBeenCalledTimes(1);
  } finally {
    unsubscribeChange();
    unsubscribe();
  }
});

async function selectServerA() {
  await configService.importConfig(
    JSON.stringify({
      servers: [
        { id: 'a', type: 'webdav', url: 'https://a.example' },
        { id: 'b', type: 'webdav', url: 'https://b.example' },
      ],
      activeServerIndex: 0,
    })
  );
}

test('并发提交 A → B → A 时，每次切服只通知一次', async () => {
  await selectServerA();
  const changed = jest.fn();
  const unsubscribe = configService.subscribeActiveServerChange(changed);
  try {
    const results = await Promise.all([
      configService.setActiveServerById('b'),
      configService.setActiveServer(1),
      configService.setActiveServer(0),
    ]);
    expect(results.map((config) => config.servers[config.activeServerIndex].id)).toEqual([
      'b',
      'b',
      'a',
    ]);
    expect(changed).toHaveBeenCalledTimes(2);
  } finally {
    unsubscribe();
  }
});

test('切服保存期间读取新配置时，切服通知已送达', async () => {
  await selectServerA();
  let release!: () => void;
  let started!: () => void;
  const saving = new Promise<void>((resolve) => {
    started = resolve;
  });
  const persisted = new Promise<void>((resolve) => {
    release = resolve;
  });
  jest.mocked(AsyncStorage.setItem).mockImplementationOnce(() => {
    started();
    return persisted;
  });
  const changed = jest.fn();
  const unsubscribe = configService.subscribeActiveServerChange(changed);
  try {
    const switching = configService.setActiveServer(1);
    await saving;
    const server = configService
      .getActiveServer()
      .then((value) => [value?.id, changed.mock.calls.length]);
    const config = configService
      .getConfig()
      .then((value) => [value.activeServerIndex, changed.mock.calls.length]);
    release();
    expect(await server).toEqual(['b', 1]);
    expect(await config).toEqual([1, 1]);
    await switching;
  } finally {
    release();
    unsubscribe();
  }
});
