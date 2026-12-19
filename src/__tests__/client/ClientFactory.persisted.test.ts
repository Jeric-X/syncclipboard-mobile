import AsyncStorage from '@react-native-async-storage/async-storage';
import { WebDAVClient } from '@/api/clients/WebDAVClient';
import { getAPIClient } from '@/services/ClientFactory';

jest.mock('expo-application', () => ({ nativeApplicationVersion: '1.0.0' }));
jest.mock('@/utils/index', () => ({ isTextInvalid: jest.fn() }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
}));

test('冷启动时并发读取同一个持久化服务器的客户端', async () => {
  const server = { id: 'a', type: 'webdav', url: 'https://a.example' };
  jest
    .mocked(AsyncStorage.getItem)
    .mockResolvedValueOnce(JSON.stringify({ servers: [server], activeServerIndex: 0 }));
  const [first, second] = await Promise.all([getAPIClient(), getAPIClient()]);
  expect(first).toBeInstanceOf(WebDAVClient);
  expect((first as WebDAVClient).getBaseURL()).toBe(server.url);
  expect(second).toBe(first);
});
