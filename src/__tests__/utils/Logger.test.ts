import AsyncStorage from '@react-native-async-storage/async-storage';
import { File } from 'expo-file-system';
import { setNativeLogLevel } from 'native-util';
import { logger } from 'react-native-logs';
import { configService } from '@/services/ConfigService';
import {
  cleanOldLogs,
  getLogDirectory,
  getLogFileUris,
  initLogger,
  setLogLevel,
} from '@/utils/Logger';

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
}));
jest.mock('native-util', () => ({
  setNativeLogLevel: jest.fn(),
  collectCrashLogs: jest.fn(),
}));
jest.mock('expo-application', () => ({}));
jest.mock('expo-file-system', () => ({
  Directory: jest.fn(() => ({ exists: false, list: jest.fn() })),
  File: class {
    delete = jest.fn();
    uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    get name() {
      return this.uri.split('/').pop();
    }
  },
  Paths: { document: 'file://documents' },
}));
jest.mock('react-native-logs', () => ({
  logger: {
    createLogger: jest.fn(() => ({
      patchConsole: jest.fn(),
      setSeverity: jest.fn(),
      info: jest.fn(),
    })),
  },
}));
jest.mock('@/utils/fileActions', () => ({}));
jest.mock('@/i18n', () => ({}));

it('读取失败后使用默认等级，切换、导入和重置时与原生同步', async () => {
  jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error('read failed'));
  const logError = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    initLogger();
    // 读取完成前不能用默认等级覆盖原生缓存。
    expect(setNativeLogLevel).not.toHaveBeenCalled();
    await configService.getConfig();
    expect(logError).toHaveBeenCalledWith(
      '[ConfigStorage] Failed to initialize:',
      expect.any(Error)
    );
    expect(setNativeLogLevel).toHaveBeenCalledWith(1);
  } finally {
    logError.mockRestore();
  }

  initLogger();
  await configService.updateModule('debug', { logLevel: 'error' });
  setLogLevel('error');
  await configService.updateModule('debug', { logLevel: 'debug' });
  await configService.importConfig(JSON.stringify({ servers: [], logLevel: 'warn' }));
  await configService.resetConfig();
  expect(jest.mocked(setNativeLogLevel).mock.calls).toEqual([[1], [3], [0], [2], [1]]);
  const instance = jest.mocked(logger.createLogger).mock.results[0].value;
  expect(instance.setSeverity.mock.calls).toEqual([
    ['info'],
    ['error'],
    ['debug'],
    ['warn'],
    ['info'],
  ]);

  await configService.updateModule('debug', { logLevel: 'error' });
  await configService.importConfig(JSON.stringify({ servers: [], logLevel: 'unknown' }));
  expect(setNativeLogLevel).toHaveBeenLastCalledWith(1);
  expect(instance.setSeverity).toHaveBeenLastCalledWith('info');

  // 设置页即使在写入失败后也可能直接修改 JS 等级，不能因此覆盖原生缓存。
  jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('write failed'));
  const saveError = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await expect(configService.updateModule('debug', { logLevel: 'debug' })).rejects.toThrow(
      'write failed'
    );
    setLogLevel('debug');
    expect(setNativeLogLevel).toHaveBeenLastCalledWith(1);
  } finally {
    saveError.mockRestore();
  }
  await configService.updateModule('debug', { logLevel: 'debug' });
  expect(setNativeLogLevel).toHaveBeenLastCalledWith(0);
});

it('跨年时按同一当地零点清理崩溃和普通日志，未完成的文件不能导出', () => {
  jest.useFakeTimers().setSystemTime(new Date(2027, 0, 2, 16));
  const directory = getLogDirectory();
  const boundary = new Date(2026, 11, 31).getTime();
  const old = new File(`crash_${boundary - 1}_81.txt`);
  const keep = new File(`crash_${boundary}_81.txt`);
  const pending = new File(`crash_${boundary}_99.txt.tmp`);
  const oldStack = new File(`crash_${boundary - 1}_81_java.txt`);
  const oldPartial = new File(`crash_${boundary - 1}_81_java.txt.tmp`);
  const stack = new File(`crash_${boundary}_81_java.txt`);
  const partial = new File(`crash_${boundary}_99_java.txt.tmp`);
  const app = new File('app_2026-12-30.txt');
  const swift = new File('swift_2026-12-31.txt');
  try {
    Object.assign(directory, { exists: true });
    jest
      .mocked(directory.list)
      .mockReturnValueOnce([old, keep, pending, oldStack, oldPartial, stack, partial, app, swift]);
    cleanOldLogs();
    expect(oldStack.delete).toHaveBeenCalledTimes(1);
    expect(oldPartial.delete).toHaveBeenCalledTimes(1);
    expect(stack.delete).not.toHaveBeenCalled();
    expect(partial.delete).not.toHaveBeenCalled();
    expect(old.delete).toHaveBeenCalledTimes(1);
    expect(app.delete).toHaveBeenCalledTimes(1);
    expect(keep.delete).not.toHaveBeenCalled();
    expect(swift.delete).not.toHaveBeenCalled();
    jest.mocked(directory.list).mockReturnValueOnce([keep, pending, stack, partial, swift]);
    expect(getLogFileUris()).toEqual([keep.uri, stack.uri, swift.uri]);
  } finally {
    Object.assign(directory, { exists: false });
    jest.useRealTimers();
  }
});
