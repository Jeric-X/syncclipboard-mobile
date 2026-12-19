/** 应用更新包的缓存、下载与 SHA-256 校验，以及 Android ABI 选择。 */
import { nativeCalculateFileHash, nativeDownloadFile } from 'native-util';
import { Paths, Directory, File } from 'expo-file-system';
import { throwIfAborted } from '@/utils/async';
import type { ReleaseAssetInfo } from '@/utils/update';
import { parseVersion, compareVersions } from '@/utils/update';
import i18n from '@/i18n';

/** APK 沿用原有缓存路径，IPA 按渠道隔离同名文件。 */
function getUpdateCachePath(version: string, asset: ReleaseAssetInfo, source?: UpdateSource): File {
  const fileName = asset.name;
  if (/[\\/]/.test(fileName)) {
    throw new Error(i18n.t('home.fileDownloadFailed'));
  }
  const directory = new Directory(Paths.cache, 'temp_files', 'updates', `v${version}`);
  if (fileName.toLowerCase().endsWith('.ipa') && source) {
    // 没有摘要时按附件区分缓存，避免同版本重新发布后继续分享旧文件。
    if (!asset.sha256 && asset.cacheId) {
      return new File(directory, source, asset.cacheId, fileName);
    }
    return new File(directory, source, fileName);
  }
  return new File(directory, fileName);
}

/**
 * 清除当前版本及更旧版本的更新包缓存目录
 * @param currentVersion 当前 app 版本字符串（如 "1.0.11"）
 */
export function cleanOldUpdateCache(currentVersion: string): void {
  const updatesDir = new Directory(Paths.cache, 'temp_files', 'updates');
  if (!updatesDir.exists) {
    return;
  }

  const currentParsed = parseVersion(currentVersion);
  if (!currentParsed) {
    return;
  }

  try {
    for (const item of updatesDir.list()) {
      // 目录名格式为 v{version}
      const name = item.uri.split('/').filter(Boolean).pop() ?? '';
      if (!name.startsWith('v')) {
        continue;
      }
      const versionStr = name.slice(1);
      const parsed = parseVersion(versionStr);
      if (!parsed) {
        continue;
      }
      // 删除 <= 当前版本的目录
      if (compareVersions(parsed, currentParsed) <= 0) {
        try {
          (item as Directory).delete();
          console.log(`[UpdateCache] deleted old cache: ${name}`);
        } catch (e) {
          console.warn(`[UpdateCache] failed to delete ${name}:`, e);
        }
      }
    }
  } catch (e) {
    console.warn('[UpdateCache] cleanOldUpdateCache error:', e);
  }
}

export type UpdateSource = 'github' | 'gitee';

const SUPPORTED_ABI_NAMES = ['arm64-v8a', 'armeabi-v7a', 'x86_64'] as const;
type ApkAbi = (typeof SUPPORTED_ABI_NAMES)[number] | 'universal';

/**
 * 根据设备支持的 ABI 列表，返回最优先使用的 ABI
 */
export function getPreferredAbi(supportedAbis: string[]): ApkAbi {
  for (const abi of supportedAbis) {
    if ((SUPPORTED_ABI_NAMES as readonly string[]).includes(abi)) {
      return abi as ApkAbi;
    }
  }
  return 'universal';
}

/**
 * 从 assets 列表中找到匹配指定 ABI 的 APK 资产
 * 优先精确匹配，找不到时回退到 universal
 */
export function findAssetForAbi(
  assets: ReleaseAssetInfo[],
  abi: ApkAbi
): ReleaseAssetInfo | undefined {
  const exact = assets.find((a) => a.name.includes(`-${abi}.apk`));
  if (exact) return exact;
  return assets.find((a) => a.name.includes('-universal.apk'));
}

export interface UpdateDownloadProgress {
  progress: number; // 0~1，未知总大小时为 -1
  bytesReceived: number;
  totalBytes: number;
}

export interface UpdateDownloadOptions {
  asset: ReleaseAssetInfo;
  source: UpdateSource;
  version: string;
  onProgress?: (info: UpdateDownloadProgress) => void;
  signal?: AbortSignal;
}

// 无摘要时检查 ZIP 文件头和目录结束记录，排除错误网页或传输截断。
// ZIP 注释最长 65535 字节，仅读取末尾有限的数据，避免将整个 IPA 载入内存。
async function hasZipStructure(file: File): Promise<boolean> {
  const handle = file.open();
  try {
    const size = handle.size ?? 0;
    const endRecordSize = 22;
    if (size < endRecordSize + 4) {
      return false;
    }
    const header = await handle.readBytes(4);
    if (
      header.length !== 4 ||
      new DataView(header.buffer, header.byteOffset, 4).getUint32(0, true) !== 0x04034b50
    ) {
      return false;
    }

    const start = Math.max(0, size - endRecordSize - 0xffff);
    handle.offset = start;
    const tail = await handle.readBytes(size - start);
    const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
    for (let i = tail.length - endRecordSize; i >= 0; i--) {
      if (view.getUint32(i, true) !== 0x06054b50) {
        continue;
      }
      const commentLength = view.getUint16(i + 20, true);
      if (i + endRecordSize + commentLength !== tail.length) {
        continue;
      }
      const directorySize = view.getUint32(i + 12, true);
      const directoryOffset = view.getUint32(i + 16, true);
      return directorySize > 0 && directoryOffset + directorySize === start + i;
    }
    return false;
  } finally {
    handle.close();
  }
}

async function verifyPackage(
  file: File,
  asset: ReleaseAssetInfo,
  signal?: AbortSignal
): Promise<void> {
  throwIfAborted(signal);
  const ipa = asset.name.toLowerCase().endsWith('.ipa');
  if (asset.sha256) {
    const hash = await nativeCalculateFileHash(file.uri, signal);
    throwIfAborted(signal);
    if (hash.toLowerCase() === asset.sha256.toLowerCase()) {
      return;
    }
    file.delete();
    if (!ipa) {
      throw new Error(i18n.t('error.apkHashMismatch', { expected: asset.sha256, actual: hash }));
    }
    throw new Error(i18n.t('home.fileDownloadFailed'));
  }

  if (!ipa) {
    return;
  }

  const validZip = await hasZipStructure(file);
  throwIfAborted(signal);
  if (!validZip) {
    file.delete();
    throw new Error(i18n.t('home.fileDownloadFailed'));
  }
}

/**
 * 使用与下载完成时相同的规则校验本地更新包
 * @returns 缓存文件的 URI（file://...），或 null
 */
export async function checkUpdateCache(
  version: string,
  asset: ReleaseAssetInfo,
  source?: UpdateSource,
  signal?: AbortSignal
): Promise<string | null> {
  throwIfAborted(signal);
  const file = getUpdateCachePath(version, asset, source);
  if (!file.exists) {
    return null;
  }

  try {
    await verifyPackage(file, asset, signal);
    // 缺少摘要和发布标识时无法区分同版本的不同 IPA。
    const unidentified = !asset.sha256 && !asset.cacheId;
    if (unidentified && asset.name.toLowerCase().endsWith('.ipa')) {
      return null;
    }
    return file.uri;
  } catch {
    throwIfAborted(signal);
    return null;
  }
}

/** 新 IPA 通过校验后再清理同一版本、同一渠道下被替换的附件。 */
function cleanReplacedIpa(file: File, asset: ReleaseAssetInfo): void {
  if (!asset.name.toLowerCase().endsWith('.ipa') || !asset.cacheId || asset.sha256) {
    return;
  }
  try {
    const channelDir = file.parentDirectory.parentDirectory;
    for (const entry of channelDir.list()) {
      if (entry.name === asset.cacheId) {
        continue;
      }
      if (entry instanceof Directory && /^(asset|release)-\d+$/.test(entry.name)) {
        entry.delete();
      }
    }
  } catch (error) {
    console.warn('[UpdateCache] failed to clean replaced IPA:', error);
  }
}

/**
 * 下载更新包并验证哈希
 * @returns 下载后文件的 URI（file://...）
 * @throws 下载失败、哈希校验失败或被取消时抛出异常
 */
export async function downloadUpdatePackage(options: UpdateDownloadOptions): Promise<string> {
  const { asset, source, version, onProgress, signal } = options;
  const url = source === 'github' ? asset.githubDownloadUrl : asset.giteeDownloadUrl;
  const destFile = getUpdateCachePath(version, asset, source);
  destFile.parentDirectory.create({ intermediates: true, idempotent: true });
  if (destFile.exists) {
    destFile.delete();
  }

  await nativeDownloadFile(
    url,
    {},
    destFile.uri,
    signal,
    onProgress
      ? (info) =>
          onProgress({
            progress: info.progress,
            bytesReceived: info.bytesTransferred,
            totalBytes: info.totalBytes,
          })
      : undefined
  );
  await verifyPackage(destFile, asset, signal);
  cleanReplacedIpa(destFile, asset);
  return destFile.uri;
}
