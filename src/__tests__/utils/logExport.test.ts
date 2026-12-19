import { Directory, File } from 'expo-file-system';
import { Platform } from 'react-native';
import { shareLogArchive, zipLogFiles } from 'native-util';
import { pickSaveDirectory, shareFile } from '@/utils/fileActions';
import { exportLogs, getLogDirectory } from '@/utils/Logger';

jest.mock('native-timer', () => ({
  nativeSleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
}));
jest.mock('native-util', () => ({
  flushNativeLogs: jest.fn(),
  shareLogArchive: jest.fn(),
  zipLogFiles: jest.fn(),
}));
jest.mock('@/services/ConfigService', () => ({}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'test-id' }));
jest.mock('expo-application', () => ({}));
jest.mock('expo-file-system', () => ({
  Directory: jest.fn(() => ({
    exists: true,
    list: jest.fn(),
    create: jest.fn(),
    delete: jest.fn(),
  })),
  File: class {
    create = jest.fn();
    uri: string;
    name: string;
    constructor(uri: string, name?: string) {
      this.name = name ?? uri;
      this.uri = 'file:///cache/' + this.name;
    }
  },
  Paths: { document: 'file://documents', cache: 'file://cache' },
}));
jest.mock('@/utils/fileActions', () => ({
  pickSaveDirectory: jest.fn(async () => 'file:///dest'),
  shareFile: jest.fn(),
  copyFileToDirectory: jest.fn(),
}));
jest.mock('@/i18n', () => ({}));

describe('导出日志的临时文件', () => {
  const platform = Platform.OS;
  const directory = getLogDirectory();
  const archive = () => jest.mocked(Directory).mock.results.at(-1)?.value;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.mocked(directory.list).mockReturnValue([new File('app_2026-12-18.txt')]);
  });

  afterEach(() => {
    Platform.OS = platform;
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  it('Android 分享面板返回后仍可读取，延时清理只影响本次导出', async () => {
    Platform.OS = 'android';
    await exportLogs('share');
    const shared = archive();
    expect(shareFile).toHaveBeenCalledWith(expect.stringMatching(/\.zip$/), expect.any(String));
    expect(shared.delete).not.toHaveBeenCalled();
    await exportLogs('save');
    expect(archive().delete).toHaveBeenCalledTimes(1);
    expect(shared.delete).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(300000);
    expect(shared.delete).toHaveBeenCalledTimes(1);
  });

  it('Android 分享挂起时允许取消等待，延迟删除已交给系统的文件', async () => {
    Platform.OS = 'android';
    const controller = new AbortController();
    jest.mocked(shareFile).mockImplementationOnce(() => {
      controller.abort();
      return new Promise(() => undefined);
    });
    await expect(exportLogs('share', controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(archive().delete).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(300000);
    expect(archive().delete).toHaveBeenCalledTimes(1);
  });

  it('iOS 保存取消后清理并可立刻重试分享', async () => {
    Platform.OS = 'ios';
    jest.mocked(pickSaveDirectory).mockResolvedValueOnce(null);
    await expect(exportLogs('save')).rejects.toMatchObject({ name: 'AbortError' });
    expect(archive().delete).toHaveBeenCalledTimes(1);
    expect(shareLogArchive).not.toHaveBeenCalled();
    await exportLogs('share');
    expect(shareLogArchive).toHaveBeenCalledTimes(1);
    expect(archive().delete).toHaveBeenCalledTimes(1);
  });

  it('打包完成前取消时不唤起系统面板', async () => {
    const controller = new AbortController();
    jest.mocked(zipLogFiles).mockImplementationOnce(async () => controller.abort());
    await expect(exportLogs('share', controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(shareFile).not.toHaveBeenCalled();
    expect(shareLogArchive).not.toHaveBeenCalled();
    expect(archive().delete).toHaveBeenCalledTimes(1);
  });
});
