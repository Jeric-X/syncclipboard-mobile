/**
 * File Action Utilities
 * 文件操作公共函数 - 打开、分享文件
 */

import * as MediaLibrary from 'expo-media-library';
import * as FileSystem from 'expo-file-system/legacy';
import { Directory, File } from 'expo-file-system';
import * as IntentLauncher from 'expo-intent-launcher';
import * as Sharing from 'expo-sharing';
import { Alert, Platform } from 'react-native';
import {
  nativeCopyFileToDirectory,
  presentFilePreview,
  resetSharingState,
  saveImageToPhotoLibrary,
  type ProgressInfo,
} from 'native-util';
import i18n from '@/i18n';

const APP_PACKAGE = 'com.jericx.syncclipboardmobile';

let pickingSaveDirectory = false;

/** 返回可访问的文件。相对路径以调用方传入的目录为基准。 */
export function getExistingFile(
  path: string | File | null | undefined,
  base?: Directory
): File | undefined {
  if (!path) {
    return undefined;
  }
  try {
    let file: File;
    if (typeof path !== 'string') {
      file = path;
    } else if (path.startsWith('/')) {
      file = new File('file:///', path);
    } else if (/^[a-z][a-z0-9+.-]*:/i.test(path)) {
      file = new File(path);
    } else if (base) {
      file = new File(base, path);
    } else {
      return undefined;
    }
    return file.exists ? file : undefined;
  } catch {
    return undefined;
  }
}

/** 选择保存目录，重复请求直接跳过，仅在用户关闭选择器时通知取消。 */
export async function pickSaveDirectory(onCancel: () => void): Promise<string | null> {
  // iOS 由原生展示层判断旧窗口是否仍在，重试时可以清理已退场的请求。
  const useJsLock = Platform.OS !== 'ios';
  if (useJsLock && pickingSaveDirectory) {
    return null;
  }
  if (useJsLock) {
    pickingSaveDirectory = true;
  }
  try {
    const directory = await Directory.pickDirectoryAsync();
    return directory.uri;
  } catch (error) {
    if (error instanceof Error && 'code' in error) {
      if (!useJsLock && error.code === 'ERR_PICKING_IN_PROGRESS') {
        return null;
      }
      const canceled =
        error.code === 'ERR_FILE_PICKING_CANCELLED' || error.code === 'ERR_PICKER_CANCELLED';
      if (canceled) {
        onCancel();
        return null;
      }
    }
    throw error;
  } finally {
    if (useJsLock) {
      pickingSaveDirectory = false;
    }
  }
}

/**
 * 将文件复制到指定目录。
 *
 * 底层通过 native 的 WritableLocation 统一处理 SAF 和 MediaStore 写入路径，
 * JS 侧完全不需要感知目标目录是否为 Downloads 根目录。
 *
 * @param fileUri      源文件 URI
 * @param directoryUri 目标目录 URI
 * @param fileName     目标文件名，为空则使用源文件名
 * @param overwrite    是否覆盖同名文件
 * @param signal       取消信号
 * @param onProgress   进度回调
 */
export async function copyFileToDirectory(
  fileUri: string,
  directoryUri: string,
  fileName: string = '',
  overwrite: boolean = false,
  signal?: AbortSignal,
  onProgress?: (info: ProgressInfo) => void
): Promise<void> {
  await nativeCopyFileToDirectory(fileUri, directoryUri, fileName, overwrite, signal, onProgress);
}

/**
 * 根据文件 URI / 文件名推断 MIME 类型
 */
export function getMimeTypeFromUri(fileUri: string): string {
  const name = fileUri.split('?')[0].toLowerCase();
  if (name.endsWith('.zip')) {
    return 'application/zip';
  }
  if (name.endsWith('.apk')) return 'application/vnd.android.package-archive';
  if (name.endsWith('.pdf')) return 'application/pdf';
  if (name.endsWith('.mp4') || name.endsWith('.mkv') || name.endsWith('.avi')) return 'video/*';
  if (name.endsWith('.mp3') || name.endsWith('.flac') || name.endsWith('.aac')) return 'audio/*';
  if (
    name.endsWith('.jpg') ||
    name.endsWith('.jpeg') ||
    name.endsWith('.png') ||
    name.endsWith('.gif') ||
    name.endsWith('.webp') ||
    name.endsWith('.bmp') ||
    name.endsWith('.prm') // expo image format
  )
    return 'image/*';
  return 'application/octet-stream';
}

/**
 * 打开文件，在 iOS 上使用系统预览。
 * - APK 安装失败时自动跳转"安装未知来源"设置页
 * - Android 7+ 要求使用 content:// URI
 */
export async function openFile(fileUri: string): Promise<void> {
  if (Platform.OS === 'ios') {
    try {
      if (!(await presentFilePreview(fileUri))) {
        Alert.alert(i18n.t('history.openFailed'), i18n.t('clipboard.previewUnavailable'));
      }
    } catch (error) {
      Alert.alert(i18n.t('history.openFailed'), error instanceof Error ? error.message : undefined);
    }
    return;
  }
  const mimeType = getMimeTypeFromUri(fileUri);

  const contentUri = await FileSystem.getContentUriAsync(fileUri);
  try {
    await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
      data: contentUri,
      type: mimeType,
      flags: 1, // FLAG_GRANT_READ_URI_PERMISSION
    });
  } catch (error) {
    // APK 安装失败时引导开启"安装未知来源"权限
    if (mimeType === 'application/vnd.android.package-archive') {
      try {
        await IntentLauncher.startActivityAsync('android.settings.MANAGE_UNKNOWN_APP_SOURCES', {
          data: `package:${APP_PACKAGE}`,
        });
      } catch {}
    }
    throw error;
  }
}

/**
 * 将文件保存到用户选择的目录（弹出系统目录选择器）
 */
export async function saveFile(fileUri: string, fileName?: string): Promise<void> {
  const name = fileName || fileUri.split('/').pop() || 'file';

  const permissions = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
  if (!permissions.granted) {
    throw new Error('Storage permission denied');
  }

  await copyFileToDirectory(fileUri, permissions.directoryUri, name, true);
}

/**
 * 通过系统分享对话框分享文件
 * 自动处理 expo-sharing 的 pendingPromise 状态 bug
 */
export async function shareFile(
  fileUri: string,
  fileName?: string,
  type?: { mimeType: string; UTI: string }
): Promise<void> {
  const mimeType = type?.mimeType ?? getMimeTypeFromUri(fileUri);
  const options = {
    mimeType,
    dialogTitle: fileName || i18n.t('common.shareFile'),
    UTI: type?.UTI ?? mimeType,
  };

  try {
    await Sharing.shareAsync(fileUri, options);
  } catch (error) {
    // 检查是否是 expo-sharing 的状态锁问题
    const errorMessage = error instanceof Error ? error.message : String(error);
    if (errorMessage.includes('Another share request is being processed')) {
      // 重置 expo-sharing 的状态并重试
      const resetSuccess = resetSharingState();
      if (resetSuccess) {
        try {
          await Sharing.shareAsync(fileUri, options);
          return; // 重试成功，直接返回
        } catch (retryError) {
          // 重试仍然失败，抛出原始错误
          throw retryError;
        }
      }
    }
    throw error;
  }
}

const gallerySaves = new Map<string, Promise<void>>();

/**
 * 保存图片到相册
 * 仅支持图片类型文件
 */
export function saveToGallery(fileUri: string): Promise<void> {
  const pending = gallerySaves.get(fileUri);
  if (pending) {
    return pending;
  }
  const operation = saveImageAsset(fileUri).finally(() => gallerySaves.delete(fileUri));
  gallerySaves.set(fileUri, operation);
  return operation;
}

async function saveImageAsset(fileUri: string): Promise<void> {
  if (Platform.OS === 'ios') {
    await saveImageToPhotoLibrary(fileUri);
    return;
  }

  const isImage = getMimeTypeFromUri(fileUri).startsWith('image/');
  if (!isImage) {
    throw new Error(i18n.t('clipboard.onlyImageToGallery'));
  }

  const { status } = await MediaLibrary.requestPermissionsAsync();
  if (status !== 'granted') {
    throw new Error('Media library permission denied');
  }

  await MediaLibrary.Asset.create(fileUri);
}
