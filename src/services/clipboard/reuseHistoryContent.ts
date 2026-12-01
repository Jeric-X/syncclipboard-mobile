import { File } from 'expo-file-system';
import { isLocalFileReady, type ClipboardContent, type HistoryItem } from '@/types/clipboard';
import { historyItemToContent } from '@/utils/clipboard/convert';
import { getHistoryFileUri } from '@/utils/fileStorage';

/** 历史附件名只允许单个路径分量。 */
export function historyAttachmentName(
  item: HistoryItem | null,
  type: ClipboardContent['type']
): string | undefined {
  const name = item?.dataName;
  if (
    item?.type !== type ||
    !item.hasData ||
    !name ||
    name === '.' ||
    name === '..' ||
    /[/\\]/.test(name) ||
    name.includes('\0')
  )
    return undefined;
  return name;
}

/** 只有类型匹配、附件已就绪且实际存在的历史内容才可用于本次复制或分享。 */
export async function reuseHistoryContent(
  item: HistoryItem | null,
  type: ClipboardContent['type'],
  signal?: AbortSignal
): Promise<ClipboardContent | null> {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (item?.type !== type || !isLocalFileReady(item)) return null;
  const content = historyItemToContent(item);
  content.timestamp = Date.now();
  if (!item.hasData) {
    if (type !== 'Text') return null;
    content.fileName = undefined;
    content.fileUri = undefined;
    return content;
  }
  const name = historyAttachmentName(item, type);
  if (!name) return null;
  const uri = await getHistoryFileUri(type, item.profileHash, name);
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (!uri) return null;
  content.fileUri = uri;
  if (type !== 'Text' && !content.fileSize) content.fileSize = new File(uri).size;
  return content;
}
