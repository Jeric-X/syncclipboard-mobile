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
