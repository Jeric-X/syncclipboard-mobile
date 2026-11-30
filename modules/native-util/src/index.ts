import { Platform } from 'react-native';
import {
  createUploadTask,
  FileSystemSessionType,
  FileSystemUploadType,
} from 'expo-file-system/legacy';
import {
  requireNativeModule,
  requireOptionalNativeModule,
  type EventSubscription,
} from 'expo-modules-core';

export interface HashProgressEvent {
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

export interface NativeUtilModuleType {
  getLegacyHistoryDatabasePath(): string | null;
  moveTaskToBack(): boolean;
  getCurrentNetworkInfo(): NativeCurrentNetworkInfo;
  isLocationServicesEnabled(): boolean;
  openLocationSettings(): boolean;
  showNotification(options: NativeNotificationOptions): boolean;
  cancelNotification(id: number): boolean;
  resetSharingState(): boolean;
  calculateStringMD5Base64(data: string): string;
  startCalculateFileMD5Base64(fileUri: string): string;
  startCalculateFileHash(fileUri: string): string;
  waitForJob(jobId: string): Promise<string>;
  cancelJob(jobId: string): Promise<void>;
  copyFile(srcUri: string, destUri: string): Promise<void>;
  startUploadFile(url: string, headers: Record<string, string>, fileUri: string): string;
  startDownloadFile(url: string, headers: Record<string, string>, fileUri: string): string;
  startUploadMultipart(
    url: string,
    headers: Record<string, string>,
    formFields: Record<string, string>,
    fileUri: string | null
  ): string;
  startZipFiles(fileUris: string[], destUri: string): string;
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
  saveClipboardImageToFile(
    destDirPath: string
  ): Promise<{ width: number; height: number; filePath: string; mimeType: string } | null>;
  setClipboardImageFromFile(fileUri: string): Promise<boolean>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  addListener(eventName: string, listener: (event: any) => void): EventSubscription;
}

const NativeUtilModule =
  Platform.OS === 'android' ? requireNativeModule<NativeUtilModuleType>('NativeUtilModule') : null;

const iosFileModule =
  Platform.OS === 'ios'
    ? requireOptionalNativeModule<Pick<NativeUtilModuleType, 'copyFile'>>('NativeUtilModule')
    : null;

export const isNativeModuleAvailable = NativeUtilModule !== null;
export const isNativeHashModuleAvailable = isNativeModuleAvailable;

/** 返回 Android 旧版 AsyncStorage 数据库的位置，仅供历史迁移读取。 */
export function getLegacyHistoryDatabasePath(): string | null {
  if (!NativeUtilModule) return null;
  return NativeUtilModule.getLegacyHistoryDatabasePath();
}

/**
 * 将应用移到后台，保持 Activity 存活（不同于 BackHandler.exitApp 可能终止 Activity）
 */
export function moveTaskToBack(): boolean {
  if (!NativeUtilModule) return false;
  return NativeUtilModule.moveTaskToBack();
}

/** 读取 Android 当前默认网络及其 LinkProperties。 */
export function getCurrentNetworkInfo(): NativeCurrentNetworkInfo | null {
  if (!NativeUtilModule) return null;
  return NativeUtilModule.getCurrentNetworkInfo();
}

/** Subscribe to Android default-network invalidation events. */
export function addNetworkChangeListener(
  listener: (event: NativeNetworkChangedEvent) => void
): EventSubscription | null {
  if (!NativeUtilModule) return null;
  return NativeUtilModule.addListener('onNetworkChanged', listener);
}

export function isLocationServicesEnabled(): boolean {
  if (!NativeUtilModule) return true;
  return NativeUtilModule.isLocationServicesEnabled();
}

export function openLocationSettings(): boolean {
  if (!NativeUtilModule) return false;
  return NativeUtilModule.openLocationSettings();
}

/** Show an Android system notification through the shared native-util implementation. */
export function showNotification(options: NativeNotificationOptions): boolean {
  if (!NativeUtilModule) return false;
  return NativeUtilModule.showNotification(options);
}

/** Cancel a system notification previously shown through native-util. */
export function cancelNotification(id: number): boolean {
  if (!NativeUtilModule) return false;
  return NativeUtilModule.cancelNotification(id);
}

/**
 * 重置 expo-sharing 的 pendingPromise 状态。
 * 用于解决 expo-sharing 的 bug：当分享对话框被取消或 Activity 重建时，
 * pendingPromise 不会被清除，导致后续分享请求被拒绝。
 */
export function resetSharingState(): boolean {
  if (!NativeUtilModule) return false;
  return NativeUtilModule.resetSharingState();
}

/**
 * 检查应用是否已加入电池优化白名单
 */
export function isIgnoringBatteryOptimizations(): boolean {
  if (!NativeUtilModule) return true;
  return NativeUtilModule.isIgnoringBatteryOptimizations();
}

/**
 * 请求加入电池优化白名单（弹出系统对话框）
 */
export function requestIgnoreBatteryOptimizations(): boolean {
  if (!NativeUtilModule) return false;
  return NativeUtilModule.requestIgnoreBatteryOptimizations();
}

/**
 * 设置是否从最近任务列表中隐藏应用
 */
export function setExcludeFromRecents(exclude: boolean): boolean {
  if (!NativeUtilModule) return false;
  return NativeUtilModule.setExcludeFromRecents(exclude);
}

/**
 * 获取设备支持的 ABI 列表（按优先级排序）
 */
export function getSupportedAbis(): string[] {
  if (!NativeUtilModule) return [];
  return NativeUtilModule.getSupportedAbis();
}

/**
 * 读取系统剪贴板中的图片，直接保存到指定目录（不经过 JS 内存）
 * 文件名由 native 侧根据 mimeType 自动确定扩展名
 * @param destDirPath 目标目录路径（file:// 格式）
 * @returns 图片信息（含完整文件路径），如果剪贴板中没有图片则返回 null
 */
export async function nativeSaveClipboardImageToFile(
  destDirPath: string
): Promise<{ width: number; height: number; filePath: string; mimeType: string } | null> {
  if (!NativeUtilModule) return null;
  return NativeUtilModule.saveClipboardImageToFile(destDirPath);
}

/**
 * 将图片文件设置到系统剪贴板（不经过 JS 内存/base64）
 * @param fileUri 图片文件 URI（file:// 格式）
 * @returns 是否成功
 */
export async function nativeSetClipboardImageFromFile(fileUri: string): Promise<boolean> {
  if (!NativeUtilModule) return false;
  return NativeUtilModule.setClipboardImageFromFile(fileUri);
}

export async function nativeCopyFile(srcUri: string, destUri: string): Promise<void> {
  const fileCopyModule = iosFileModule ?? NativeUtilModule;
  if (!fileCopyModule) {
    throw new Error('NativeUtilModule is not available on this platform');
  }
  await fileCopyModule.copyFile(srcUri, destUri);
}

export async function nativeCopyFileToDirectory(
  srcUri: string,
  directoryUri: string,
  fileName: string = '',
  overwrite: boolean = false,
  signal?: AbortSignal,
  onProgress?: (info: ProgressInfo) => void
): Promise<void> {
  if (!NativeUtilModule) {
    throw new Error('NativeUtilModule is not available on this platform');
  }

  if (signal?.aborted) {
    throw new DOMException('Copy aborted', 'AbortError');
  }

  let progressSub: EventSubscription | null = null;
  let resolvedJobId: string | null = null;
  if (onProgress) {
    progressSub = NativeUtilModule.addListener('onCopyProgress', (event: CopyProgressEvent) => {
      if (resolvedJobId && event.jobId === resolvedJobId) {
        onProgress({
          progress: event.progress,
          bytesTransferred: event.bytesCopied,
          totalBytes: event.totalBytes,
        });
      }
    });
  }

  const jobId = NativeUtilModule.startCopyFileToDirectory(
    srcUri,
    directoryUri,
    fileName,
    overwrite
  );
  resolvedJobId = jobId;

  const abortHandler = () => NativeUtilModule.cancelJob(jobId);
  signal?.addEventListener('abort', abortHandler);

  try {
    await NativeUtilModule.waitForJob(jobId);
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

export async function nativeCalculateFileHash(
  fileUri: string,
  signal?: AbortSignal,
  onProgress?: (progress: number) => void
): Promise<string> {
  if (!NativeUtilModule) {
    throw new Error('NativeUtilModule is not available on this platform');
  }

  let progressSub: EventSubscription | null = null;
  if (onProgress) {
    progressSub = NativeUtilModule.addListener('onHashProgress', (event: HashProgressEvent) => {
      onProgress(event.progress);
    });
  }

  const jobId = NativeUtilModule.startCalculateFileHash(fileUri);

  const abortHandler = () => NativeUtilModule.cancelJob(jobId);
  signal?.addEventListener('abort', abortHandler);

  try {
    const result = await NativeUtilModule.waitForJob(jobId);
    return result;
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

/**
 * 计算字符串内容的 MD5 并返回 Base64 编码（用于 Content-MD5 header）
 */
export function nativeCalculateStringMD5Base64(data: string): string {
  if (!NativeUtilModule) {
    throw new Error('NativeUtilModule is not available on this platform');
  }
  return NativeUtilModule.calculateStringMD5Base64(data);
}

/**
 * 计算文件的 MD5 并返回 Base64 编码（用于 Content-MD5 header）
 * 使用原生异步计算，支持取消
 */
export async function nativeCalculateFileMD5Base64(
  fileUri: string,
  signal?: AbortSignal
): Promise<string> {
  if (!NativeUtilModule) {
    throw new Error('NativeUtilModule is not available on this platform');
  }

  const jobId = NativeUtilModule.startCalculateFileMD5Base64(fileUri);

  const abortHandler = () => NativeUtilModule.cancelJob(jobId);
  signal?.addEventListener('abort', abortHandler);

  try {
    const result = await NativeUtilModule.waitForJob(jobId);
    return result;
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
  }
}

export async function nativeUploadFile(
  url: string,
  headers: Record<string, string>,
  fileUri: string,
  signal?: AbortSignal,
  onProgress?: (info: ProgressInfo) => void
): Promise<void> {
  if (Platform.OS === 'ios') {
    return uploadFileOnIOS(url, headers, fileUri, signal, onProgress);
  }
  if (!NativeUtilModule) {
    throw new Error('NativeUtilModule is not available on this platform');
  }

  if (signal?.aborted) {
    throw new DOMException('Upload aborted', 'AbortError');
  }

  let progressSub: EventSubscription | null = null;
  let resolvedJobId: string | null = null;
  if (onProgress) {
    progressSub = NativeUtilModule.addListener('onUploadProgress', (event: UploadProgressEvent) => {
      if (resolvedJobId && event.jobId === resolvedJobId) {
        onProgress({
          progress: event.progress,
          bytesTransferred: event.bytesWritten,
          totalBytes: event.totalBytes,
        });
      }
    });
  }

  const jobId = NativeUtilModule.startUploadFile(url, headers, fileUri);
  resolvedJobId = jobId;

  const abortHandler = () => NativeUtilModule.cancelJob(jobId);
  signal?.addEventListener('abort', abortHandler);

  try {
    await NativeUtilModule.waitForJob(jobId);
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

async function uploadFileOnIOS(
  url: string,
  headers: Record<string, string>,
  fileUri: string,
  signal?: AbortSignal,
  onProgress?: (info: ProgressInfo) => void
): Promise<void> {
  const abortError = () => Object.assign(new Error('Upload aborted'), { name: 'AbortError' });
  if (signal?.aborted) throw abortError();

  const task = createUploadTask(
    url,
    fileUri,
    {
      headers,
      httpMethod: 'PUT',
      uploadType: FileSystemUploadType.BINARY_CONTENT,
      sessionType: FileSystemSessionType.FOREGROUND,
    },
    ({ totalBytesSent, totalBytesExpectedToSend }) => {
      if (!signal?.aborted) {
        onProgress?.({
          progress: totalBytesExpectedToSend > 0 ? totalBytesSent / totalBytesExpectedToSend : -1,
          bytesTransferred: totalBytesSent,
          totalBytes: totalBytesExpectedToSend,
        });
      }
    }
  );
  const cancel = () => {
    void task.cancelAsync().catch(() => undefined);
  };
  signal?.addEventListener('abort', cancel);
  try {
    const result = await task.uploadAsync().catch((error: unknown) => {
      if (signal?.aborted) throw abortError();
      cancel();
      throw error;
    });
    if (signal?.aborted || !result) throw abortError();
    if (result.status < 200 || result.status >= 300) {
      throw new Error(`HTTP ${result.status}: ${result.body ?? ''}`);
    }
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

export async function nativeZipFiles(
  fileUris: string[],
  destUri: string,
  signal?: AbortSignal,
  onProgress?: (info: ProgressInfo) => void
): Promise<void> {
  if (!NativeUtilModule) {
    throw new Error('NativeUtilModule is not available on this platform');
  }

  if (signal?.aborted) {
    throw new DOMException('Zip aborted', 'AbortError');
  }

  let progressSub: EventSubscription | null = null;
  let resolvedJobId: string | null = null;
  if (onProgress) {
    progressSub = NativeUtilModule.addListener('onZipProgress', (event: ZipProgressEvent) => {
      if (resolvedJobId && event.jobId === resolvedJobId) {
        onProgress({
          progress: event.progress,
          bytesTransferred: event.bytesWritten,
          totalBytes: event.totalBytes,
        });
      }
    });
  }

  const jobId = NativeUtilModule.startZipFiles(fileUris, destUri);
  resolvedJobId = jobId;

  const abortHandler = () => NativeUtilModule.cancelJob(jobId);
  signal?.addEventListener('abort', abortHandler);

  try {
    await NativeUtilModule.waitForJob(jobId);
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

export async function nativeUnzipFile(
  zipUri: string,
  destDirUri: string,
  signal?: AbortSignal,
  onProgress?: (info: ProgressInfo) => void
): Promise<void> {
  if (!NativeUtilModule) {
    throw new Error('NativeUtilModule is not available on this platform');
  }

  if (signal?.aborted) {
    throw new DOMException('Unzip aborted', 'AbortError');
  }

  let progressSub: EventSubscription | null = null;
  let resolvedJobId: string | null = null;
  if (onProgress) {
    progressSub = NativeUtilModule.addListener('onZipProgress', (event: ZipProgressEvent) => {
      if (resolvedJobId && event.jobId === resolvedJobId) {
        onProgress({
          progress: event.progress,
          bytesTransferred: event.bytesWritten,
          totalBytes: event.totalBytes,
        });
      }
    });
  }

  const jobId = NativeUtilModule.startUnzipFile(zipUri, destDirUri);
  resolvedJobId = jobId;

  const abortHandler = () => NativeUtilModule.cancelJob(jobId);
  signal?.addEventListener('abort', abortHandler);

  try {
    await NativeUtilModule.waitForJob(jobId);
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
  if (!NativeUtilModule) {
    throw new Error('NativeUtilModule is not available on this platform');
  }

  if (signal?.aborted) {
    throw new DOMException('Upload aborted', 'AbortError');
  }

  let progressSub: EventSubscription | null = null;
  let resolvedJobId: string | null = null;
  if (onProgress) {
    progressSub = NativeUtilModule.addListener('onUploadProgress', (event: UploadProgressEvent) => {
      if (resolvedJobId && event.jobId === resolvedJobId) {
        onProgress({
          progress: event.progress,
          bytesTransferred: event.bytesWritten,
          totalBytes: event.totalBytes,
        });
      }
    });
  }

  const jobId = NativeUtilModule.startUploadMultipart(url, headers, formFields, fileUri ?? null);
  resolvedJobId = jobId;

  const abortHandler = () => NativeUtilModule.cancelJob(jobId);
  signal?.addEventListener('abort', abortHandler);

  try {
    await NativeUtilModule.waitForJob(jobId);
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

export async function nativeDownloadFile(
  url: string,
  headers: Record<string, string>,
  fileUri: string,
  signal?: AbortSignal,
  onProgress?: (info: ProgressInfo) => void
): Promise<void> {
  if (!NativeUtilModule) {
    throw new Error('NativeUtilModule is not available on this platform');
  }

  if (signal?.aborted) {
    throw new DOMException('Download aborted', 'AbortError');
  }

  let progressSub: EventSubscription | null = null;
  let resolvedJobId: string | null = null;
  if (onProgress) {
    progressSub = NativeUtilModule.addListener(
      'onDownloadProgress',
      (event: DownloadProgressEvent) => {
        if (resolvedJobId && event.jobId === resolvedJobId) {
          onProgress({
            progress: event.progress,
            bytesTransferred: event.bytesRead,
            totalBytes: event.totalBytes,
          });
        }
      }
    );
  }

  const jobId = NativeUtilModule.startDownloadFile(url, headers, fileUri);
  resolvedJobId = jobId;

  const abortHandler = () => NativeUtilModule.cancelJob(jobId);
  signal?.addEventListener('abort', abortHandler);

  try {
    await NativeUtilModule.waitForJob(jobId);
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
