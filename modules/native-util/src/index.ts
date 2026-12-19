import { Platform } from 'react-native';
import { requireNativeModule, type EventSubscription } from 'expo-modules-core';

export interface HashProgressEvent {
  jobId: string;
  progress: number;
  bytesRead: number;
  totalBytes: number;
}

export interface UploadProgressEvent {
  jobId: string;
  progress: number;
  bytesWritten: number;
  totalBytes: number;
}

export interface DownloadProgressEvent {
  jobId: string;
  progress: number;
  bytesRead: number;
  totalBytes: number;
}

export interface ZipProgressEvent {
  jobId: string;
  progress: number;
  bytesWritten: number;
  totalBytes: number;
}

export interface CopyProgressEvent {
  jobId: string;
  progress: number;
  bytesCopied: number;
  totalBytes: number;
}

export interface ProgressInfo {
  progress: number;
  bytesTransferred: number;
  totalBytes: number;
}

export interface NativeCurrentNetworkInfo {
  isConnected: boolean;
  isInternetReachable: boolean | null;
  type: 'wifi' | 'cellular' | 'ethernet' | 'vpn' | 'other' | 'none' | 'unknown';
  ssid: string | null;
  ssidPermissionGranted: boolean;
  locationServicesEnabled: boolean;
  ipAddresses: string[];
}

export interface NativeNetworkChangedEvent {
  capturedAt: number;
}

export type NativeNotificationImportance = 'min' | 'low' | 'default' | 'high';

export interface NativeNotificationOptions {
  id: number;
  channelId: string;
  channelName: string;
  title: string;
  content: string;
  importance?: NativeNotificationImportance;
  timeoutMs?: number;
  autoCancel?: boolean;
  openApp?: boolean;
}

interface ClipboardImageFile {
  width: number;
  height: number;
  filePath: string;
  mimeType: string;
  fileExtension?: string;
}

export type IosNotificationPermission = 'undetermined' | 'granted' | 'denied';

export type WifiLocationState =
  | 'undetermined'
  | 'granted'
  | 'limited'
  | 'restricted'
  | 'blocked'
  | 'disabled'
  | 'unavailable';

export interface WidgetAppearance {
  style: string;
  artworkRoot: string;
  simplifiedChinese: boolean;
}

export interface NativeUtilModuleType {
  getWidgetAppearance(): WidgetAppearance;
  setWidgetStyle(style: string): Promise<void>;
  startNetworkPathCheck(origin: string | null): string;
  wifiLocationPermission(request: boolean): Promise<WifiLocationState>;
  presentFilePreview(fileUri: string): Promise<boolean>;
  setNativeLogLevel(severity: number): void;
  collectCrashLogs?(since: number): void;
  markLogsCleared?(): boolean;
  flushNativeLogs(): void;
  shareLogArchive(fileUri: string): Promise<void>;
  getLegacyHistoryDatabasePath(): string | null;
  moveTaskToBack(): boolean;
  getCurrentNetworkInfo(): NativeCurrentNetworkInfo;
  isLocationServicesEnabled(): boolean;
  openLocationSettings(): boolean;
  notificationPermission(request: boolean): Promise<IosNotificationPermission>;
  showNotification(options: NativeNotificationOptions): boolean | Promise<boolean>;
  cancelNotification(id: number): boolean;
  resetSharingState(): boolean;
  calculateStringMD5Base64(data: string): string;
  startCalculateFileMD5Base64(fileUri: string): string;
  startCalculateTextHash(value: string, escaped: boolean): string;
  startCalculateFileHash(fileUri: string): string;
  waitForJob(jobId: string): Promise<string>;
  cancelJob(jobId: string): Promise<void>;
  startCopyFile(srcUri: string, destUri: string): string;
  startUploadFile(url: string, headers: Record<string, string>, fileUri: string): string;
  startDownloadFile(
    url: string,
    headers: Record<string, string>,
    fileUri: string,
    sha256Header: string | null
  ): string;
  startUploadMultipart(
    url: string,
    headers: Record<string, string>,
    formFields: Record<string, string>,
    fileUri: string | null
  ): string;
  startZipFiles(fileUris: string[], destUri: string): string;
  startZipLogFiles(fileUris: string[], destUri: string): string;
  startUnzipFile(zipUri: string, destDirUri: string): string;
  startCopyFileToDirectory(
    srcUri: string,
    directoryUri: string,
    fileName: string,
    overwrite: boolean
  ): string;
  isIgnoringBatteryOptimizations(): boolean;
  requestIgnoreBatteryOptimizations(): boolean;
  setExcludeFromRecents(exclude: boolean): boolean;
  getSupportedAbis(): string[];
  hasClipboardImage?(): Promise<boolean>;
  saveClipboardImageToFile(destDirPath: string): Promise<ClipboardImageFile | null>;
  setClipboardImageFromFile(fileUri: string): Promise<boolean>;
  saveImageToPhotoLibrary?(fileUri: string): Promise<void>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  addListener(eventName: string, listener: (event: any) => void): EventSubscription;
}

// The bridge contract is required on mobile. Probe individual methods only for an actual fallback.
const NativeUtilModule: NativeUtilModuleType | null =
  Platform.OS === 'android' || Platform.OS === 'ios'
    ? requireNativeModule<NativeUtilModuleType>('NativeUtilModule')
    : null;

function getNativeUtilModule(): NativeUtilModuleType {
  if (!NativeUtilModule) throw new Error('NativeUtilModule is not available on this platform');
  return NativeUtilModule;
}

/** 桌面小组件的样式由原生端持久化，应用未启动时桌面也能恢复。 */
export function getWidgetAppearance(): WidgetAppearance {
  return getNativeUtilModule().getWidgetAppearance();
}

/** 应用样式并通知桌面刷新已添加的小组件。 */
export function setWidgetStyle(style: string): Promise<void> {
  return getNativeUtilModule().setWidgetStyle(style);
}

export const isNativeModuleAvailable = NativeUtilModule !== null;

/** iOS 仅在指定目标时发起 TCP 连接。诊断失败不能覆盖原始请求错误。 */
export async function checkNetworkPath(origin: string | null, signal: AbortSignal) {
  if (Platform.OS !== 'ios' || signal.aborted) {
    return null;
  }
  try {
    const native = getNativeUtilModule();
    const id = native.startNetworkPathCheck(origin);
    const cancel = () => {
      void native.cancelJob(id).catch(() => undefined);
    };
    signal.addEventListener('abort', cancel);
    try {
      const result = await native.waitForJob(id);
      switch (result) {
        case 'wifiDenied':
        case 'cellularDenied':
        case 'localNetworkDenied':
        case 'vpnInactive':
        case 'unknown':
          return result;
        default:
          return null;
      }
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  } catch {
    return null;
  }
}

/** 同步 JS 的最低日志等级，供原生模块在下次 JS 启动前使用。 */
export function setNativeLogLevel(severity: number): void {
  NativeUtilModule?.setNativeLogLevel(severity);
}

/** 仅在原生端支持系统崩溃诊断时收集保留期内的记录。 */
export function collectCrashLogs(since: number): void {
  NativeUtilModule?.collectCrashLogs?.(since);
}

/** 清空后不再从系统导入已删除的记录。 */
export function markLogsCleared(): boolean {
  return NativeUtilModule?.markLogsCleared?.() ?? true;
}

/** 导出或清除前等待此前入队的原生日志写入完成。 */
export function flushNativeLogs(): void {
  NativeUtilModule?.flushNativeLogs();
}

/** 等待 iOS 分享面板结束，包括在选定的分享操作内取消。 */
export async function shareLogArchive(fileUri: string): Promise<void> {
  if (Platform.OS !== 'ios') {
    throw new Error('Log archive sharing requires iOS');
  }
  await getNativeUtilModule().shareLogArchive(fileUri);
}

/** 显示 iOS 系统文件预览，不支持预览时返回 false。 */
export async function presentFilePreview(fileUri: string): Promise<boolean> {
  if (Platform.OS !== 'ios') {
    return false;
  }
  return getNativeUtilModule().presentFilePreview(fileUri);
}

/** 将原始图片文件添加到 iOS 系统照片图库。 */
export async function saveImageToPhotoLibrary(fileUri: string): Promise<void> {
  if (!NativeUtilModule?.saveImageToPhotoLibrary) {
    throw new Error('Saving original photos is unavailable on this platform');
  }
  await NativeUtilModule.saveImageToPhotoLibrary(fileUri);
}

/** 返回 Android 旧版 AsyncStorage 数据库的位置，仅供历史迁移读取。 */
export function getLegacyHistoryDatabasePath(): string | null {
  return NativeUtilModule?.getLegacyHistoryDatabasePath?.() ?? null;
}

/**
 * 将应用移到后台，保持 Activity 存活（不同于 BackHandler.exitApp 可能终止 Activity）
 */
export function moveTaskToBack(): boolean {
  return NativeUtilModule?.moveTaskToBack?.() ?? false;
}

/** 读取 Android 当前默认网络及其 LinkProperties。 */
export function getCurrentNetworkInfo(): NativeCurrentNetworkInfo | null {
  return NativeUtilModule?.getCurrentNetworkInfo?.() ?? null;
}

/** Subscribe to Android default-network invalidation events. */
export function addNetworkChangeListener(
  listener: (event: NativeNetworkChangedEvent) => void
): EventSubscription | null {
  if (!NativeUtilModule?.getCurrentNetworkInfo) return null;
  return NativeUtilModule.addListener('onNetworkChanged', listener);
}

/** 仅在用户明确请求时触发 iOS 使用期间定位授权。 */
export async function wifiLocationPermission(request: boolean): Promise<WifiLocationState> {
  if (Platform.OS !== 'ios') {
    return 'unavailable';
  }
  return getNativeUtilModule().wifiLocationPermission(request);
}

export function isLocationServicesEnabled(): boolean {
  return NativeUtilModule?.isLocationServicesEnabled?.() ?? true;
}

export function openLocationSettings(): boolean {
  return NativeUtilModule?.openLocationSettings?.() ?? false;
}

/** 读取 iOS 通知权限，只有显式请求时才允许系统弹出授权框。 */
export async function iosNotificationPermission(
  request: boolean
): Promise<IosNotificationPermission> {
  if (Platform.OS !== 'ios') {
    return 'denied';
  }
  return getNativeUtilModule().notificationPermission(request);
}

/** 提交本地系统通知，Android 同步返回，iOS 等待系统接收请求。 */
export function showNotification(options: NativeNotificationOptions): boolean | Promise<boolean> {
  return NativeUtilModule?.showNotification(options) ?? false;
}

/** Cancel a system notification previously shown through native-util. */
export function cancelNotification(id: number): boolean {
  return NativeUtilModule?.cancelNotification?.(id) ?? false;
}

/**
 * 重置 expo-sharing 的 pendingPromise 状态。
 * 用于解决 expo-sharing 的 bug：当分享对话框被取消或 Activity 重建时，
 * pendingPromise 不会被清除，导致后续分享请求被拒绝。
 */
export function resetSharingState(): boolean {
  return NativeUtilModule?.resetSharingState?.() ?? false;
}

/**
 * 检查应用是否已加入电池优化白名单
 */
export function isIgnoringBatteryOptimizations(): boolean {
  return NativeUtilModule?.isIgnoringBatteryOptimizations?.() ?? true;
}

/**
 * 请求加入电池优化白名单（弹出系统对话框）
 */
export function requestIgnoreBatteryOptimizations(): boolean {
  return NativeUtilModule?.requestIgnoreBatteryOptimizations?.() ?? false;
}

/**
 * 设置是否从最近任务列表中隐藏应用
 */
export function setExcludeFromRecents(exclude: boolean): boolean {
  return NativeUtilModule?.setExcludeFromRecents?.(exclude) ?? false;
}

/**
 * 获取设备支持的 ABI 列表（按优先级排序）
 */
export function getSupportedAbis(): string[] {
  return NativeUtilModule?.getSupportedAbis?.() ?? [];
}

/** 检查原生读取器支持的图片表示；未提供该检查的平台沿用 Expo。 */
export function nativeHasClipboardImage(): Promise<boolean> | undefined {
  return NativeUtilModule?.hasClipboardImage?.();
}

/**
 * 读取系统剪贴板中的图片，直接保存到指定目录（不经过 JS 内存）
 * 文件名由 native 侧根据 mimeType 自动确定扩展名
 * @param destDirPath 目标目录路径（file:// 格式）
 * @returns 图片信息（含完整文件路径），如果剪贴板中没有图片则返回 null
 */
export async function nativeSaveClipboardImageToFile(
  destDirPath: string
): Promise<ClipboardImageFile | null> {
  return NativeUtilModule?.saveClipboardImageToFile(destDirPath) ?? null;
}

/**
 * 将图片文件设置到系统剪贴板（不经过 JS 内存/base64）
 * @param fileUri 图片文件 URI（file:// 格式）
 * @returns 是否成功
 */
export async function nativeSetClipboardImageFromFile(fileUri: string): Promise<boolean> {
  return getNativeUtilModule().setClipboardImageFromFile(fileUri);
}

/** Copy to a local file URI. A cancelled copy leaves the previous file intact. */
export async function nativeCopyFile(
  srcUri: string,
  destUri: string,
  signal?: AbortSignal,
  onProgress?: (info: ProgressInfo) => void
): Promise<void> {
  const nativeModule = getNativeUtilModule();
  await runCopyJob(
    nativeModule,
    () => nativeModule.startCopyFile(srcUri, destUri),
    signal,
    onProgress
  );
}

export async function nativeCopyFileToDirectory(
  srcUri: string,
  directoryUri: string,
  fileName: string = '',
  overwrite: boolean = false,
  signal?: AbortSignal,
  onProgress?: (info: ProgressInfo) => void
): Promise<void> {
  const nativeModule = getNativeUtilModule();
  await runCopyJob(
    nativeModule,
    () => nativeModule.startCopyFileToDirectory(srcUri, directoryUri, fileName, overwrite),
    signal,
    onProgress
  );
}

async function runCopyJob(
  nativeModule: NativeUtilModuleType,
  start: () => string,
  signal?: AbortSignal,
  onProgress?: (info: ProgressInfo) => void
): Promise<void> {
  if (signal?.aborted) {
    throw Object.assign(new Error('Copy aborted'), { name: 'AbortError' });
  }

  let progressSub: EventSubscription | null = null;
  let resolvedJobId: string | null = null;
  if (onProgress) {
    progressSub = nativeModule.addListener('onCopyProgress', (event: CopyProgressEvent) => {
      if (signal?.aborted || event.jobId !== resolvedJobId) {
        return;
      }
      onProgress({
        progress: event.progress,
        bytesTransferred: event.bytesCopied,
        totalBytes: event.totalBytes,
      });
    });
  }

  const abortHandler = () => {
    if (resolvedJobId) {
      void nativeModule.cancelJob(resolvedJobId).catch(() => undefined);
    }
  };
  try {
    resolvedJobId = start();
    signal?.addEventListener('abort', abortHandler);
    await nativeModule.waitForJob(resolvedJobId);
  } catch (error) {
    if (
      error instanceof Error &&
      ((error as { code?: string }).code === 'CANCELLED' ||
        error.message === 'Operation was cancelled')
    ) {
      const abortError = new Error('Operation was aborted');
      abortError.name = 'AbortError';
      throw abortError;
    }
    throw error;
  } finally {
    signal?.removeEventListener('abort', abortHandler);
    progressSub?.remove();
  }
}

// 总量未知时比例和总量均为 0，仍报告已读字节。读完后按实际长度报告 1，包括空文件。
type HashProgress = (progress: number, bytesRead: number, totalBytes: number) => void;

/** 计算文件 SHA-256，返回大写十六进制摘要。 */
export function nativeCalculateFileHash(
  fileUri: string,
  signal?: AbortSignal,
  onProgress?: HashProgress
): Promise<string> {
  return runDigestJob((module) => module.startCalculateFileHash(fileUri), signal, onProgress);
}

/**
 * 计算字符串内容的 MD5 并返回 Base64 编码（用于 Content-MD5 header）
 */
export function nativeCalculateStringMD5Base64(data: string): string {
  return getNativeUtilModule().calculateStringMD5Base64(data);
}

/**
 * 计算文件的 MD5 并返回 Base64 编码（用于 Content-MD5 header）
 * 使用原生异步计算，支持取消
 */
export function nativeCalculateFileMD5Base64(
  fileUri: string,
  signal?: AbortSignal,
  onProgress?: HashProgress
): Promise<string> {
  return runDigestJob((module) => module.startCalculateFileMD5Base64(fileUri), signal, onProgress);
}

/** 原生任务返回「大写 SHA-256:UTF-8 字节数」，两者来自同一份编码。 */
export async function nativeCalculateTextHash(text: string, signal?: AbortSignal) {
  // Expo 的字符串桥接会在 NUL 处截断，iOS 还会去掉开头的 BOM。仅这两种情况用 JSON 转义。
  const result = await runDigestJob((module) => {
    const escaped = text.startsWith('\uFEFF') || text.includes('\0');
    if (!escaped) {
      return module.startCalculateTextHash(text, false);
    }
    // Swift JSONDecoder 拒绝孤立代理码元。优先匹配完整代理对，剩余码元按 TextEncoder 替换。
    const wellFormed = text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g, (match) =>
      match.length === 2 ? match : '\uFFFD'
    );
    return module.startCalculateTextHash(JSON.stringify(wellFormed), true);
  }, signal);
  const match = /^([A-F0-9]{64}):(\d+)$/.exec(result);
  if (!match) {
    throw new Error('Invalid native text hash result');
  }
  return { hash: match[1], byteLength: Number(match[2]) };
}

function digestAbortError() {
  return Object.assign(new Error('Operation was aborted'), { name: 'AbortError' });
}

async function runDigestJob(
  start: (module: NativeUtilModuleType) => string,
  signal?: AbortSignal,
  onProgress?: HashProgress
): Promise<string> {
  if (signal?.aborted) {
    throw digestAbortError();
  }
  const nativeModule = getNativeUtilModule();
  let jobId: string | undefined;
  let progressSub: EventSubscription | undefined;
  const abortHandler = () => {
    if (jobId) {
      void nativeModule.cancelJob(jobId).catch(() => undefined);
    }
  };

  try {
    if (onProgress) {
      progressSub = nativeModule.addListener('onHashProgress', (event: HashProgressEvent) => {
        if (jobId && event.jobId === jobId && !signal?.aborted) {
          onProgress(event.progress, event.bytesRead, event.totalBytes);
        }
      });
    }
    jobId = start(nativeModule);
    signal?.addEventListener('abort', abortHandler);
    const result = await nativeModule.waitForJob(jobId);
    if (!signal?.aborted) {
      return result;
    }
  } catch (error) {
    const cancelled =
      error instanceof Error &&
      ((error as { code?: string }).code === 'CANCELLED' ||
        error.message === 'Operation was cancelled');
    if (!signal?.aborted && !cancelled) {
      throw error;
    }
  } finally {
    jobId = undefined;
    signal?.removeEventListener('abort', abortHandler);
    progressSub?.remove();
  }
  throw digestAbortError();
}

export async function nativeUploadFile(
  url: string,
  headers: Record<string, string>,
  fileUri: string,
  signal?: AbortSignal,
  onProgress?: (info: ProgressInfo) => void
): Promise<void> {
  const nativeModule = getNativeUtilModule();

  if (signal?.aborted) {
    throw Object.assign(new Error('Upload aborted'), { name: 'AbortError' });
  }

  let progressSub: EventSubscription | null = null;
  let resolvedJobId: string | null = null;
  if (onProgress) {
    progressSub = nativeModule.addListener('onUploadProgress', (event: UploadProgressEvent) => {
      if (!signal?.aborted && resolvedJobId && event.jobId === resolvedJobId) {
        onProgress({
          progress: event.progress,
          bytesTransferred: event.bytesWritten,
          totalBytes: event.totalBytes,
        });
      }
    });
  }

  const abortHandler = () => {
    if (resolvedJobId) void nativeModule.cancelJob(resolvedJobId).catch(() => undefined);
  };
  try {
    resolvedJobId = nativeModule.startUploadFile(url, headers, fileUri);
    signal?.addEventListener('abort', abortHandler);
    await nativeModule.waitForJob(resolvedJobId);
    if (signal?.aborted) throw Object.assign(new Error('Upload aborted'), { name: 'AbortError' });
  } catch (error) {
    if (
      signal?.aborted ||
      (error instanceof Error &&
        ((error as { code?: string }).code === 'CANCELLED' ||
          error.message === 'Operation was cancelled'))
    ) {
      const abortError = new Error('Operation was aborted');
      abortError.name = 'AbortError';
      throw abortError;
    }
    throw error;
  } finally {
    signal?.removeEventListener('abort', abortHandler);
    progressSub?.remove();
  }
}

export async function nativeZipFiles(
  fileUris: string[],
  destUri: string,
  signal?: AbortSignal,
  onProgress?: (info: ProgressInfo) => void
): Promise<void> {
  const nativeModule = getNativeUtilModule();
  return runZipJob(
    nativeModule,
    () => nativeModule.startZipFiles(fileUris, destUri),
    'Zip aborted',
    signal,
    onProgress
  );
}

/** 打包仍在写入的日志文件。 */
export async function zipLogFiles(
  fileUris: string[],
  destUri: string,
  signal?: AbortSignal
): Promise<void> {
  const nativeModule = getNativeUtilModule();
  return runZipJob(
    nativeModule,
    () => nativeModule.startZipLogFiles(fileUris, destUri),
    'Zip aborted',
    signal
  );
}

export async function nativeUnzipFile(
  zipUri: string,
  destDirUri: string,
  signal?: AbortSignal,
  onProgress?: (info: ProgressInfo) => void
): Promise<void> {
  const nativeModule = getNativeUtilModule();
  return runZipJob(
    nativeModule,
    () => nativeModule.startUnzipFile(zipUri, destDirUri),
    'Unzip aborted',
    signal,
    onProgress
  );
}

async function runZipJob(
  nativeModule: NativeUtilModuleType,
  start: () => string,
  abortMessage: string,
  signal?: AbortSignal,
  onProgress?: (info: ProgressInfo) => void
): Promise<void> {
  if (signal?.aborted) {
    throw Object.assign(new Error(abortMessage), { name: 'AbortError' });
  }

  let progressSub: EventSubscription | null = null;
  let resolvedJobId: string | null = null;
  if (onProgress) {
    progressSub = nativeModule.addListener('onZipProgress', (event: ZipProgressEvent) => {
      if (signal?.aborted) {
        return;
      }
      if (resolvedJobId && event.jobId === resolvedJobId) {
        onProgress({
          progress: event.progress,
          bytesTransferred: event.bytesWritten,
          totalBytes: event.totalBytes,
        });
      }
    });
  }

  const abortHandler = () => {
    if (resolvedJobId) {
      void nativeModule.cancelJob(resolvedJobId).catch(() => undefined);
    }
  };
  try {
    resolvedJobId = start();
    signal?.addEventListener('abort', abortHandler);
    await nativeModule.waitForJob(resolvedJobId);
  } catch (error) {
    if (
      error instanceof Error &&
      ((error as { code?: string }).code === 'CANCELLED' ||
        error.message === 'Operation was cancelled')
    ) {
      const abortError = new Error('Operation was aborted');
      abortError.name = 'AbortError';
      throw abortError;
    }
    throw error;
  } finally {
    signal?.removeEventListener('abort', abortHandler);
    progressSub?.remove();
  }
}

export async function nativeUploadMultipart(
  url: string,
  headers: Record<string, string>,
  formFields: Record<string, string>,
  fileUri?: string,
  signal?: AbortSignal,
  onProgress?: (info: ProgressInfo) => void
): Promise<void> {
  const nativeModule = getNativeUtilModule();

  if (signal?.aborted) {
    throw Object.assign(new Error('Upload aborted'), { name: 'AbortError' });
  }

  let progressSub: EventSubscription | null = null;
  let resolvedJobId: string | null = null;
  if (onProgress) {
    progressSub = nativeModule.addListener('onUploadProgress', (event: UploadProgressEvent) => {
      if (!signal?.aborted && resolvedJobId && event.jobId === resolvedJobId) {
        onProgress({
          progress: event.progress,
          bytesTransferred: event.bytesWritten,
          totalBytes: event.totalBytes,
        });
      }
    });
  }

  const abortHandler = () => {
    if (resolvedJobId) void nativeModule.cancelJob(resolvedJobId).catch(() => undefined);
  };
  try {
    resolvedJobId = nativeModule.startUploadMultipart(url, headers, formFields, fileUri ?? null);
    signal?.addEventListener('abort', abortHandler);
    await nativeModule.waitForJob(resolvedJobId);
    if (signal?.aborted) throw Object.assign(new Error('Upload aborted'), { name: 'AbortError' });
  } catch (error) {
    if (
      signal?.aborted ||
      (error instanceof Error &&
        ((error as { code?: string }).code === 'CANCELLED' ||
          error.message === 'Operation was cancelled'))
    ) {
      const abortError = new Error('Operation was aborted');
      abortError.name = 'AbortError';
      throw abortError;
    }
    const conflictPrefix = 'HTTP 409: ';
    if (error instanceof Error && error.message.startsWith(conflictPrefix)) {
      let response: unknown;
      try {
        response = JSON.parse(error.message.slice(conflictPrefix.length));
      } catch {
        // A long conflict response can exceed the native error-body limit.
      }
      throw Object.assign(error, { statusCode: 409, response });
    }
    throw error;
  } finally {
    signal?.removeEventListener('abort', abortHandler);
    progressSub?.remove();
  }
}

/** 指定响应头时，原生下载流在替换目标前校验该头提供的 SHA-256。 */
export async function nativeDownloadFile(
  url: string,
  headers: Record<string, string>,
  fileUri: string,
  signal?: AbortSignal,
  onProgress?: (info: ProgressInfo) => void,
  sha256Header: string | null = null
): Promise<void> {
  const nativeModule = getNativeUtilModule();

  if (signal?.aborted) {
    throw Object.assign(new Error('Download aborted'), { name: 'AbortError' });
  }

  let progressSub: EventSubscription | null = null;
  let resolvedJobId: string | null = null;
  if (onProgress) {
    progressSub = nativeModule.addListener('onDownloadProgress', (event: DownloadProgressEvent) => {
      if (!signal?.aborted && resolvedJobId && event.jobId === resolvedJobId) {
        onProgress({
          progress: event.progress,
          bytesTransferred: event.bytesRead,
          totalBytes: event.totalBytes,
        });
      }
    });
  }

  const abortHandler = () => {
    if (resolvedJobId) void nativeModule.cancelJob(resolvedJobId).catch(() => undefined);
  };
  try {
    resolvedJobId = nativeModule.startDownloadFile(url, headers, fileUri, sha256Header);
    signal?.addEventListener('abort', abortHandler);
    await nativeModule.waitForJob(resolvedJobId);
  } catch (error) {
    if (
      error instanceof Error &&
      ((error as { code?: string }).code === 'CANCELLED' ||
        error.message === 'Operation was cancelled')
    ) {
      const abortError = new Error('Operation was aborted');
      abortError.name = 'AbortError';
      throw abortError;
    }
    throw error;
  } finally {
    signal?.removeEventListener('abort', abortHandler);
    progressSub?.remove();
  }
}
