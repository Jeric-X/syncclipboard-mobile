import axios, { type AxiosAdapter } from 'axios';
import { Platform } from 'react-native';
import { AuthService } from '@/api/AuthService';
import { SyncClipboardClient } from '@/api/clients/SyncClipboardClient';
import { WebDAVClient } from '@/api/clients/WebDAVClient';

const mockWithUrl = jest.fn().mockReturnThis();
jest.mock('@microsoft/signalr', () => ({
  LogLevel: { Information: 2 },
  HubConnectionBuilder: jest.fn(() => ({
    withUrl: mockWithUrl,
    withAutomaticReconnect: jest.fn().mockReturnThis(),
    configureLogging: jest.fn().mockReturnThis(),
    build: () => ({
      on: jest.fn(),
      onreconnecting: jest.fn(),
      onreconnected: jest.fn(),
      onclose: jest.fn(),
      start: jest.fn(),
      stop: jest.fn(),
    }),
  })),
}));

afterEach(() => {
  mockWithUrl.mockClear();
  jest.restoreAllMocks();
});

// 固定 UTF-8 字节和 Base64，避免用被测编码器生成期望值。第二组来自 RFC 7617 §2.1。
it.each([
  ['user', 'password', '757365723a70617373776f7264', 'dXNlcjpwYXNzd29yZA=='],
  ['test', '123£', '746573743a313233c2a3', 'dGVzdDoxMjPCow=='],
  ['用户', '密码', 'e794a8e688b73ae5af86e7a081', '55So5oi3OuWvhueggQ=='],
  ['café', 'päss', '636166c3a93a70c3a47373', 'Y2Fmw6k6cMOkc3M='],
  [' 😀 ', ' e\u0301:🔑 ', '20f09f9880203a2065cc813af09f949120', 'IPCfmIAgOiBlzIE68J+UkSA='],
])(
  'HTTP、WebDAV 和 JS SignalR 使用相同的 UTF-8 Basic 凭据（%s）',
  async (username, password, hex, base64) => {
    jest.replaceProperty(Platform, 'OS', 'web');
    const headers: unknown[] = [];
    const adapter: AxiosAdapter = async (config) => {
      headers.push(config.headers.get('Authorization'));
      return { config, data: '1.0', status: 200, statusText: 'OK', headers: {} };
    };
    jest.replaceProperty(axios.defaults, 'adapter', adapter);
    const baseURL = 'https://sync.example.com';
    const authService = new AuthService(username, password);
    const client = new SyncClipboardClient({ baseURL, authService });
    const webdav = new WebDAVClient({ baseURL, username, password });

    await client.getVersion();
    await webdav.getVersion();
    await client.connectSignalR();
    await client.dispose();

    const expected = `Basic ${base64}`;
    expect(headers).toEqual([expected, expected]);
    expect(mockWithUrl).toHaveBeenCalledWith(
      `${baseURL}/SyncClipboardHub`,
      expect.objectContaining({ headers: { Authorization: expected } })
    );
    const encoded = authService.getAuthHeader().slice('Basic '.length);
    expect(Buffer.from(encoded, 'base64').toString('hex')).toBe(hex);
  }
);
