/**
 * Profile ID Utilities
 * ProfileId 工具函数
 */

import { ClipboardContentType } from '@/types/api';

/**
 * 生成 profileId
 */
export function getProfileId(type: string, hash: string): string {
  return `${type}-${hash}`;
}

/**
 * 从 profileId 解析 type 和 hash
 */
export function parseProfileId(
  profileId: string
): { type: ClipboardContentType; hash: string } | null {
  const parts = profileId.split('-');
  if (parts.length < 2) {
    return null;
  }
  const type = parts[0] as ClipboardContentType;
  const hash = parts.slice(1).join('-');
  if (!['Text', 'Image', 'File', 'Group'].includes(type)) {
    return null;
  }
  return { type, hash };
}

/** 供 Map、Set 及图片分页等内存索引使用，保留协议和存储中的原值。 */
export function hashKey(hash: string): string {
  'worklet';
  return hash.toLowerCase();
}

/** 协议摘要忽略大小写。缺失的摘要不能用来确认两份内容相同。 */
export function compareHash(a?: string | null, b?: string | null): boolean {
  'worklet';
  return !!a && !!b && (a === b || hashKey(a) === hashKey(b));
}
