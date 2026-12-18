import { logger, consoleTransport } from 'react-native-logs';
import { Paths, Directory, File } from 'expo-file-system';
import { writeAsStringAsync } from 'expo-file-system/legacy';
import { Platform } from 'react-native';
import { randomUUID } from 'expo-crypto';
import {
  setNativeLogLevel,
  collectCrashLogs,
  markLogsCleared,
  flushNativeLogs,
  zipLogFiles,
  shareLogArchive,
} from 'native-util';
import * as Application from 'expo-application';
import { saveFile } from './fileActions';
import i18n from '@/i18n';
import { configService } from '@/services/ConfigService';

const LOG_DIR = new Directory(Paths.document, 'logs');
const MAX_LOG_DAYS = 3;

function formatLocalDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatLocalDateTime(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  return `${year}-${month}-${day}_${hours}-${minutes}-${seconds}`;
}

function formatLocalTimestamp(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}

const LOG_LEVELS = { debug: 0, info: 1, warn: 2, error: 3 };
export type LogLevel = keyof typeof LOG_LEVELS;

export interface LogConfig {
  level: LogLevel;
  enableConsole: boolean;
}

interface CustomTransportOptions {
  _custom?: string;
}

let isInitialized = false;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let logInstance: any = null;
let currentLogLevel: LogLevel | undefined;
let hasLoadedConfigLogLevel = false;
let hasLoggedSystemInfo = false;

const customFileTransport = (props: {
  msg: string;
  rawMsg: unknown;
  level: { severity: number; text: string };
  extension?: string | null;
  options?: CustomTransportOptions;
}): void => {
  try {
    if (!LOG_DIR.exists) {
      LOG_DIR.create({ idempotent: true });
    }

    const today = new Date();
    const dateStr = formatLocalDate(today);
    const fileName = `app_${dateStr}.txt`;
    const logFile = new File(LOG_DIR, fileName);

    const timestamp = formatLocalTimestamp(today);
    const level = props.level.text.toUpperCase();
    const extension = props.extension ? ` [${props.extension}]` : '';
    const message = props.msg;

    const logLine = `${timestamp} ${level}${extension}: ${message}\n`;

    writeAsStringAsync(logFile.uri, logLine, { append: true }).catch((error) => {
      console.error('Failed to write log file:', error);
    });
  } catch (error) {
    console.error('Failed to write log file:', error);
  }
};

function loadConfiguredLogLevel(): void {
  if (hasLoadedConfigLogLevel) {
    return;
  }

  hasLoadedConfigLogLevel = true;
  configService
    .getConfig()
    .then((config) => {
      // 读取失败时 ConfigStorage 返回默认配置，原生缓存也应切回默认等级。
      applyConfiguredLogLevel(config.logLevel);
      logSystemInfoOnce();
    })
    .catch((error) => {
      console.error('Failed to load configured log level:', error);
      logSystemInfoOnce();
    });
}

export function initLogger(config?: Partial<LogConfig>): void {
  if (isInitialized) {
    if (config?.level) {
      setLogLevel(config.level);
    } else {
      loadConfiguredLogLevel();
    }
    return;
  }

  const logConfig = {
    level: config?.level ?? currentLogLevel ?? 'info',
    enableConsole: config?.enableConsole ?? true,
  };

  const transports = logConfig.enableConsole
    ? [consoleTransport, customFileTransport]
    : [customFileTransport];

  logInstance = logger.createLogger({
    levels: LOG_LEVELS,
    severity: logConfig.level,
    transport: transports,
    async: true,
    dateFormat: 'iso',
    printLevel: true,
    printDate: true,
  });

  logInstance.patchConsole();
  isInitialized = true;

  // 配置导入和重置也会修改等级。仅在首次初始化时订阅。
  configService.subscribe((config, previous) => {
    if (config.logLevel !== previous?.logLevel) {
      applyConfiguredLogLevel(config.logLevel);
    }
  });

  const firstDay = firstLogDay();
  cleanOldLogs(firstDay);
  collectCrashLogs(firstDay.getTime());
  if (!config?.level) {
    loadConfiguredLogLevel();
  } else {
    setLogLevel(config.level);
    logSystemInfoOnce();
  }
}

function logSystemInfoOnce(): void {
  if (hasLoggedSystemInfo) {
    return;
  }
  hasLoggedSystemInfo = true;

  const system = Platform.constants as {
    systemName?: string;
    osVersion?: string;
    Release?: string;
    Version?: number;
    Manufacturer?: string;
    Model?: string;
    interfaceIdiom?: string;
  };
  const appVersion = Application.nativeApplicationVersion ?? 'unknown';
  const buildVersion = Application.nativeBuildVersion ?? 'unknown';
  const release = system.osVersion ?? system.Release ?? Platform.Version;
  const api = system.Version ? ` (API ${system.Version})` : '';
  const device = [system.Manufacturer, system.Model ?? system.interfaceIdiom]
    .filter(Boolean)
    .join(' ');
  const details = [
    `App started | version: ${appVersion} (build ${buildVersion})`,
    `${system.systemName ?? Platform.OS} ${release}${api}`,
    device,
  ];
  logInstance.info(details.filter(Boolean).join(' | '));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getLogger(): any {
  if (!logInstance) {
    initLogger();
  }
  return logInstance;
}

// 只缓存启动时读取的配置和提交成功的变更，避免把 JS 临时等级写入原生存储。
function applyConfiguredLogLevel(level: LogLevel): void {
  // 导入的配置可能包含未知等级。
  const valid =
    typeof level === 'string' && Object.prototype.hasOwnProperty.call(LOG_LEVELS, level);
  const next = valid ? level : 'info';
  setLogLevel(next);
  setNativeLogLevel(LOG_LEVELS[next]);
}

/** 修改当前 JS 日志等级。 */
export function setLogLevel(level: LogLevel): void {
  if (currentLogLevel === level) {
    return;
  }
  logInstance?.setSeverity(level);
  currentLogLevel = level;
}

export function getLogDirectory(): Directory {
  return LOG_DIR;
}

export function getLogFilePaths(): string[] {
  if (!LOG_DIR.exists) {
    return [];
  }

  const files = LOG_DIR.list();
  return files
    .filter((entry): entry is File => entry instanceof File)
    .filter((file) => file.name.endsWith('.txt'))
    .map((file) => file.uri);
}

export function calculateLogSize(): number {
  if (!LOG_DIR.exists) {
    return 0;
  }

  let totalSize = 0;
  const files = LOG_DIR.list();

  for (const entry of files) {
    if (entry instanceof File) {
      try {
        const info = entry.info();
        totalSize += info.size || 0;
      } catch {
        // ignore
      }
    }
  }

  return totalSize;
}

export function clearLogs(): void {
  flushNativeLogs();
  const marked = markLogsCleared();
  if (LOG_DIR.exists) {
    const files = LOG_DIR.list();
    for (const entry of files) {
      try {
        if (entry instanceof File) {
          // MetricKit 可随时投递，原生队列已同步标记并删除此前的崩溃文件。
          if (Platform.OS === 'ios' && entry.name.startsWith('crash_')) {
            continue;
          }
          entry.delete();
        }
      } catch {
        // ignore
      }
    }
  }
  // 磁盘已满时，先释放日志占用的空间再重试写入清空标记。
  if (!marked && !markLogsCleared()) {
    throw new Error('Failed to persist log clear marker');
  }
}

function firstLogDay(): Date {
  const firstDay = new Date();
  firstDay.setDate(firstDay.getDate() - MAX_LOG_DAYS + 1);
  firstDay.setHours(0, 0, 0, 0);
  return firstDay;
}

/** 按本地日期保留今天和前两天，系统退出记录使用相同的时间边界。 */
export function cleanOldLogs(firstDay = firstLogDay()): void {
  if (!LOG_DIR.exists) {
    return;
  }

  const cutoff = formatLocalDate(firstDay);

  for (const entry of LOG_DIR.list()) {
    if (!(entry instanceof File)) {
      continue;
    }
    const match = entry.name.match(/^(?:app|kotlin|swift)_(\d{4}-\d{2}-\d{2})\.txt$/);
    const crash = entry.name.match(/^crash_(\d+)_\d+\.txt(?:\.tmp)?$/);
    const expired = crash ? Number(crash[1]) < firstDay.getTime() : match && match[1] < cutoff;
    if (expired) {
      try {
        entry.delete();
      } catch {
        // ignore
      }
    }
  }
}

export const log = {
  debug: (...args: unknown[]) => getLogger().debug(args.length === 1 ? args[0] : args),
  info: (...args: unknown[]) => getLogger().info(args.length === 1 ? args[0] : args),
  warn: (...args: unknown[]) => getLogger().warn(args.length === 1 ? args[0] : args),
  error: (...args: unknown[]) => getLogger().error(args.length === 1 ? args[0] : args),
};

export function getLogFileUris(): string[] {
  if (!LOG_DIR.exists) {
    return [];
  }

  return LOG_DIR.list()
    .filter((entry): entry is File => entry instanceof File && entry.name.endsWith('.txt'))
    .map((file) => file.uri);
}

export async function saveLogsToFile(signal?: AbortSignal): Promise<'saved' | 'shareSheetClosed'> {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') {
    throw new Error('Log export requires Android or iOS');
  }

  flushNativeLogs();
  const fileUris = getLogFileUris();
  if (fileUris.length === 0) {
    throw new Error(i18n.t('settings.noLogsToExport'));
  }

  const zipName = `logs_${formatLocalDateTime(new Date())}.zip`;
  const directory = new Directory(Paths.cache, 'log-exports', randomUUID());
  const zip = new File(directory, zipName);
  directory.create({ intermediates: true });

  try {
    await zipLogFiles(fileUris, zip.uri, signal);
    if (signal?.aborted) {
      throw Object.assign(new Error('Export canceled'), { name: 'AbortError' });
    }
    if (Platform.OS === 'ios') {
      await shareLogArchive(zip.uri);
      return 'shareSheetClosed';
    }
    await saveFile(zip.uri, zip.name);
    return 'saved';
  } finally {
    try {
      directory.delete();
    } catch {
      // 临时文件由系统缓存管理。
    }
  }
}
