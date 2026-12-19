import type { HistoryItem } from '@/types/clipboard';

/** 本次服务器声明的可补传字段。 */
export interface HistoryCapabilities {
  historyTitle: boolean;
  historyTags: boolean;
}

type Metadata = Pick<HistoryItem, 'title' | 'tags'>;

/** 区分单条元数据校验失败与网络、数据库等需要中止整批同步的错误。 */
export class InvalidHistoryMetadataError extends Error {}

/** 仅在服务器支持、尚未赋值且本地有内容时补传，不能恢复已清空或已删除的数据。 */
export function needsMetadataBackfill(
  local: Metadata,
  remote: Metadata,
  capabilities?: HistoryCapabilities
): boolean {
  const missingTitle = capabilities?.historyTitle && remote.title == null && !!local.title;
  const missingTags = capabilities?.historyTags && remote.tags == null && !!local.tags?.length;
  return !!(missingTitle || missingTags);
}

/** 与桌面端一致，按 Unicode 码点计数，拒绝无效代理项、控制符和换行。 */
function normalizeName(value: string, limit: number): string {
  if (typeof value !== 'string') {
    throw new InvalidHistoryMetadataError('Expected history title or tag to be a string');
  }
  const name = value.normalize('NFC').replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
  const invalid = /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(name);
  if (invalid || [...name].length > limit) {
    throw new InvalidHistoryMetadataError('Invalid history title or tag');
  }
  return name;
}

/** 只处理本地输入。保留未触碰的旧标题，只有明确清空输入框才提交空字符串。 */
export function normalizeTitleEdit(input: string | undefined, original?: string) {
  if (input === undefined || input === (original ?? '')) {
    return undefined;
  }
  if (input === '') {
    return '';
  }
  const title = normalizeName(
    input.replace(/^[\p{White_Space}\uFEFF]+|[\p{White_Space}\uFEFF]+$/gu, ''),
    256
  );
  return title && title !== original ? title : undefined;
}

/** 旧服务器的 null 和缺失字段都不代表清空。 */
export function normalizeHistoryMetadata(input: {
  title?: string | null;
  tags?: readonly string[] | null;
}): Metadata {
  const metadata: Metadata = {};
  if (input.title != null) {
    metadata.title = normalizeName(input.title, 256);
  }
  if (input.tags != null) {
    if (!Array.isArray(input.tags)) {
      throw new InvalidHistoryMetadataError('Expected history tags to be an array');
    }
    const names = input.tags.map((name) => normalizeName(name, 64));
    const tags = [...new Set(names)].sort();
    if (tags.includes('') || tags.length > 32) {
      throw new InvalidHistoryMetadataError('Invalid history tags');
    }
    metadata.tags = tags;
  }
  return metadata;
}

/** 只写入用户改动的字段；批量操作始终保留各条记录原有的其他标签。 */
export function editTags(
  existing: readonly string[] | undefined,
  add: readonly string[],
  remove: readonly string[]
) {
  const retained = (existing ?? []).filter((tag) => !remove.includes(tag));
  return normalizeHistoryMetadata({ tags: [...retained, ...add] }).tags!;
}

/** 已规范化的标签按序比较，保留未知与空集合的区别。 */
export function sameTags(a: HistoryItem['tags'], b: HistoryItem['tags']): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b || a.length !== b.length) {
    return false;
  }
  return a.every((name, index) => name === b[index]);
}
