/**
 * Conversion Utilities
 * 转换工具函数
 */

import { normalizeHistoryMetadata } from '@/services/history/historyMetadata';
import { HistoryRecordDto } from '@/types/history';
import { HistoryItem, HistorySyncStatus, createHistoryItem } from '@/types/clipboard';
import { ClipboardContentType, ProfileDto } from '@/types/api';
import { ClipboardContent } from '@/types';
import { throwIfAborted } from '@/utils/async';
import { calculateContentHash, calculateFileHash, calculateFileHashes } from '@/utils/hash';

// ─── ProfileDto ↔ ClipboardContent ────────────────────────────────────────────

export interface ContentToProfileDtoOptions {
  signal?: AbortSignal;
}

/**
 * 将 ClipboardContent 转换为 ProfileDto
 */
export async function contentToProfileDto(
  content: ClipboardContent,
  options?: ContentToProfileDtoOptions
): Promise<ProfileDto> {
  const { type, text = '', fileName, fileSize, fileUri } = content;
  const signal = options?.signal;
  const singleFileUri = type === 'Image' || type === 'File' ? fileUri : undefined;
  let { profileHash } = content;
  let transferDataHash: string | undefined;

  if (singleFileUri && !profileHash) {
    ({ profileHash, fileHash: transferDataHash } = await calculateFileHashes(
      singleFileUri,
      fileName,
      signal
    ));
  } else {
    profileHash ||= await calculateContentHash(content, signal);
    if (singleFileUri) {
      transferDataHash = content.transferDataHash;
      if (type === 'Image') {
        transferDataHash ??= content.localClipboardHash;
      }
    }
  }

  const inlineText = type === 'Text' && !(fileUri && fileName);
  if (inlineText) {
    return { type, text, hash: profileHash, hasData: false };
  }

  // 同一文件组重新打包后的 ZIP 字节可能不同，长文本的 text 也可能只有预览。
  if (fileUri && !transferDataHash) {
    transferDataHash = await calculateFileHash(fileUri, signal);
    throwIfAborted(signal);
  }

  const attachment = {
    hash: profileHash,
    transferDataHash,
    hasData: true,
    dataName: fileName,
    size: fileSize,
  };
  switch (type) {
    case 'Text':
      return { type, text, ...attachment };
    case 'Image':
      return { type, text: text || '[图片]', ...attachment };
    case 'File':
      return { type, text: text || fileName || '[文件]', ...attachment };
    case 'Group':
      return { type, text: text || '[文件组]', ...attachment };
    default:
      throw new Error(`Unsupported clipboard type: ${type}`);
  }
}

/**
 * 将 ProfileDto 转换为 ClipboardContent
 */
export function profileDtoToContent(profile: ProfileDto): ClipboardContent {
  const { type, text, hash, hasData, dataName, size } = profile;

  const baseContent: ClipboardContent = {
    type: type as ClipboardContentType,
    text,
    profileHash: hash?.toUpperCase(),
    timestamp: Date.now(),
    hasData,
  };

  if (hasData) {
    baseContent.transferDataHash = profile.transferDataHash;
    switch (type) {
      case 'Text':
        return { ...baseContent, fileName: dataName, fileSize: size || text?.length || 0 };
      case 'Image':
        return { ...baseContent, fileName: dataName, fileSize: size };
      case 'File':
      case 'Group':
        return { ...baseContent, fileName: dataName, fileSize: size };
    }
  }

  if (type === 'Text') {
    return { ...baseContent, fileSize: size || text?.length || 0 };
  }

  return baseContent;
}

// ─── MIME / 文件扩展名工具 ────────────────────────────────────────────────────

/** 与桌面端 ImageTool.FileIsImage 的单文件记录规则保持一致。 */
export function getSingleFileProfileType(fileName: string): 'Image' | 'File' {
  return /\.(jpg|jpeg|gif|bmp|png)$/i.test(fileName) ? 'Image' : 'File';
}

export function getExtensionFromMimeType(mimeType: string): string {
  const mimeToExt: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/apng': 'png',
    'image/vnd.mozilla.apng': 'png',
    'image/pjpeg': 'jpg',
    'image/ms-bmp': 'bmp',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/svg+xml': 'svg',
    'image/bmp': 'bmp',
    'image/heic': 'heic',
    'image/heif': 'heif',
    'image/tiff': 'tiff',
    'image/avif': 'avif',
    'text/plain': 'txt',
    'text/html': 'html',
    'application/pdf': 'pdf',
    'application/zip': 'zip',
    'application/json': 'json',
    'application/xml': 'xml',
  };
  const mime = mimeType
    .split(';')[0]
    .trim()
    .toLowerCase()
    .replace(/^image\/x-/, 'image/');
  return mimeToExt[mime] || 'bin';
}

export function getExtensionFromFileName(fileName: string): string {
  const match = fileName.match(/\.([^.]+)$/);
  return match ? match[1].toLowerCase() : 'bin';
}

// ─── 剪贴板类型辅助 ───────────────────────────────────────────────────────────

export function getClipboardTypeDisplayName(type: ClipboardContentType): string {
  const displayNames: Record<ClipboardContentType, string> = {
    Text: '文本',
    Image: '图片',
    File: '文件',
    Group: '文件组',
  };
  return displayNames[type] || '未知';
}

export function getClipboardTypeIcon(type: ClipboardContentType): string {
  const icons: Record<ClipboardContentType, string> = {
    Text: 'text',
    Image: 'image',
    File: 'file',
    Group: 'folder',
  };
  return icons[type] || 'help';
}

export function validateClipboardContent(content: ClipboardContent): boolean {
  if (!content || !content.type) return false;
  switch (content.type) {
    case 'Text':
      return typeof content.text === 'string' && content.text.length > 0;
    case 'Image':
    case 'File':
    case 'Group':
      return Boolean(content.fileUri || content.fileName);
    default:
      return false;
  }
}

// ─── ClipboardContent → ClipboardItem ────────────────────────────────────────

/**
 * 将 ClipboardContent 转换为 ClipboardItem，填充默认元数据。
 * @param content 剪贴板内容
 * @param overrides 覆盖默认字段
 */
export function clipboardContentToItem(
  content: ClipboardContent,
  overrides?: Partial<HistoryItem>
): HistoryItem {
  return createHistoryItem({
    type: content.type,
    text: content.text,
    profileHash: content.profileHash || '',
    localClipboardHash: content.localClipboardHash,
    hasData: content.hasData,
    dataName: content.fileName,
    size: content.fileSize,
    timestamp: content.timestamp || Date.now(),
    fileUri: content.fileUri,
    ...overrides,
  });
}

export function historyItemToContent(item: HistoryItem): ClipboardContent {
  return {
    type: item.type,
    text: item.text,
    fileUri: item.fileUri,
    fileName: item.dataName,
    fileSize: item.size,
    profileHash: item.profileHash,
    localClipboardHash: item.localClipboardHash,
    hasData: item.hasData,
  };
}

// ─── HistoryRecordDto ↔ ClipboardItem ────────────────────────────────────────

/**
 * 根据 HistoryRecordDto 推断数据文件名（DTD 不含 dataName 字段，需根据类型推断）：
 * - File / Image：使用 text 字段（服务器将文件名存入 text）
 * - Text with hasData：生成 "Text_<timestamp>_<random>.txt"
 * - Group：生成 "Group_<timestamp>_<random>.zip"
 * - 其他 / 无 hasData：undefined
 */
function getDataNameFromDto(dto: HistoryRecordDto): string | undefined {
  if (!dto.hasData) return undefined;
  switch (dto.type) {
    case 'File':
    case 'Image':
      return dto.text || undefined;
    case 'Text': {
      const timestamp = Date.now();
      const randomPart = Math.random().toString(36).substring(2, 8);
      return `Text_${timestamp}_${randomPart}.txt`;
    }
    case 'Group': {
      const timestamp = Date.now();
      const randomPart = Math.random().toString(36).substring(2, 8);
      return `Group_${timestamp}_${randomPart}.zip`;
    }
    default:
      return undefined;
  }
}

/**
 * 将 HistoryRecordDto 转换为 ClipboardItem
 */
export function dtoToHistoryItem(dto: HistoryRecordDto): HistoryItem {
  return {
    type: dto.type as ClipboardContentType,
    text: dto.text || '',
    profileHash: dto.hash.toUpperCase(),
    hasData: dto.hasData || false,
    dataName: dto.hasData ? getDataNameFromDto(dto) : undefined,
    size: dto.size ?? 0,
    timestamp: dto.createTime ? new Date(dto.createTime).getTime() : Date.now(),
    ...normalizeHistoryMetadata(dto),
    starred: dto.starred ?? false,
    pinned: dto.pinned ?? false,
    syncStatus: HistorySyncStatus.Synced,
    version: dto.version ?? 0,
    lastModified: dto.lastModified ? new Date(dto.lastModified).getTime() : Date.now(),
    lastAccessed: dto.lastAccessed ? new Date(dto.lastAccessed).getTime() : Date.now(),
    isDeleted: dto.isDeleted ?? false,
  };
}

/** 远端未提供的标志保留为未知。旧服务端没有修改时间时仅比较版本号。 */
export function toRemoteHistoryItem(dto: HistoryRecordDto) {
  const record = dtoToHistoryItem(dto);
  if (!Number.isFinite(record.timestamp)) {
    record.timestamp = Date.now();
  }
  if (!dto.lastModified || !Number.isFinite(record.lastModified)) {
    record.lastModified = 0;
  }
  return { ...record, starred: dto.starred, pinned: dto.pinned, isDeleted: dto.isDeleted };
}

/**
 * 将 ClipboardItem 转换为 HistoryRecordDto
 */
export function historyItemToDto(item: HistoryItem): HistoryRecordDto {
  const hash = item.profileHash.includes('-')
    ? item.profileHash.split('-').slice(1).join('-')
    : item.profileHash;

  return {
    hash,
    type: item.type,
    text: item.text,
    createTime: item.timestamp ? new Date(item.timestamp).toISOString() : undefined,
    lastModified: item.lastModified ? new Date(item.lastModified).toISOString() : undefined,
    lastAccessed: item.lastAccessed ? new Date(item.lastAccessed).toISOString() : undefined,
    title: item.title,
    tags: item.tags?.slice(),
    starred: item.starred,
    pinned: item.pinned,
    size: item.size,
    hasData: item.hasData,
    version: item.version,
    isDeleted: item.isDeleted,
  };
}
