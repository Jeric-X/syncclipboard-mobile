import type { HistoryItem } from '@/types/clipboard';
import { getExistingFile } from '@/utils/fileActions';

/** 长文本的长度和文件组的原始大小不能用于校验传输文件。 */
export function attachmentByteSize(
  type: HistoryItem['type'],
  size?: number,
  existing?: HistoryItem | null
): number | undefined {
  if (type !== 'Image' && type !== 'File') {
    return undefined;
  }
  // 旧记录和 SignalR 会把缺失的大小填成 0，不能据此认定附件一定为空。
  if (size != null && size > 0) {
    return size;
  }
  const recorded = existing?.type === type ? existing.size : undefined;
  return recorded != null && recorded > 0 ? recorded : undefined;
}

/** 仅复用同类型、仍存在且没有已知大小冲突的历史附件。 */
export function recordedAttachmentUri(
  existing: HistoryItem | undefined | null,
  type: HistoryItem['type'],
  expectedSize?: number
): string | undefined {
  if (existing?.type !== type || !existing.fileUri) {
    return undefined;
  }
  const file = getExistingFile(existing.fileUri);
  if (!file) {
    return undefined;
  }
  const bytes = attachmentByteSize(type, expectedSize, existing);
  if (bytes === undefined) {
    return file.uri;
  }
  const size = file.size;
  return size == null || size === bytes ? file.uri : undefined;
}
