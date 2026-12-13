import type { ClipboardContent } from '@/types/clipboard';
import type { ProgressCallback } from '../history/HistoryTransferQueue';

// 队列可以在剪贴板请求退出前取消传输，或在请求退出后继续使用原回调。
export const activeClipboardDownloads = new WeakMap<ProgressCallback, ClipboardContent>();

/** 比较两个 ClipboardContent 是否代表相同内容（用于去重继承判断） */
export function isSameContent(a: ClipboardContent, b: ClipboardContent): boolean {
  if (a.type !== b.type) {
    return false;
  }
  if (a.profileHash && b.profileHash) {
    return a.profileHash === b.profileHash;
  }
  if (a.type === 'Text') {
    return a.text === b.text;
  }
  return a.fileName === b.fileName && a.fileSize === b.fileSize;
}

/** 附件缺少哈希时，区分同一段预览文字对应的内联文本和文件。 */
export function isSameDownload(a: ClipboardContent, b: ClipboardContent): boolean {
  // 附件哈希出现或消失时，即使同名同尺寸也要重新下载。
  if ((a.hasData || b.hasData) && Boolean(a.profileHash) !== Boolean(b.profileHash)) {
    return false;
  }
  if (a.profileHash && b.profileHash) {
    return a.type === b.type && a.profileHash === b.profileHash;
  }
  return (
    isSameContent(a, b) &&
    a.hasData === b.hasData &&
    (!a.hasData || (a.fileName === b.fileName && a.fileSize === b.fileSize))
  );
}
