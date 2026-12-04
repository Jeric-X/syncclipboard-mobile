import { getAPIClient } from '@/services/ClientFactory';
import { configService } from '@/services/ConfigService';
import type { ServerConfig } from '@/types/api';
import { WebDAVClient } from '@/api/clients/WebDAVClient';

jest.mock('expo-application', () => ({ nativeApplicationVersion: '1.0.0' }));
jest.mock('@/utils/index', () => ({ isTextInvalid: jest.fn() }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
}));

test('冷启动读取 A 期间提交 B，迟到的读取复用已发布的 B', async () => {
  let finishRead!: (server: ServerConfig) => void;
  const snapshot = new Promise<ServerConfig>((resolve) => {
    finishRead = resolve;
  });
  const reader = jest.spyOn(configService, 'getActiveServer').mockReturnValue(snapshot);
  try {
    const pending = getAPIClient();
    const serverB: ServerConfig = { id: 'b', type: 'webdav', url: 'https://b.example' };
    await configService.addServer(serverB);
    finishRead({ id: 'a', type: 'webdav', url: 'https://a.example' });
    const client = await pending;
    expect(client).toBeInstanceOf(WebDAVClient);
    expect((client as WebDAVClient).getBaseURL()).toBe(serverB.url);
    expect(await getAPIClient()).toBe(client);
  } finally {
    reader.mockRestore();
  }
});
