import { compareHash } from '@/utils/clipboard/profileId';
import type { ClipboardContent } from '@/types/clipboard';

/** 旧协议可能只提供原文。仅摘要可以忽略大小写。 */
export function matchesClipboardHash(content: ClipboardContent, previous?: string | null) {
  return content.profileHash
    ? compareHash(content.profileHash, previous)
    : content.text === previous;
}

/** 比较两个 ClipboardContent 是否代表相同内容（用于去重继承判断） */
export function isSameContent(a: ClipboardContent, b: ClipboardContent): boolean {
  if (a.type !== b.type) {
    return false;
  }
  if (a.profileHash && b.profileHash) {
    return compareHash(a.profileHash, b.profileHash);
  }
  if (a.type === 'Text') {
    return a.text === b.text;
  }
  return a.fileName === b.fileName && a.fileSize === b.fileSize;
}

/** 附件缺少哈希时，区分同一段预览文字对应的内联文本和文件。 */
export function isSameDownload(a: ClipboardContent, b: ClipboardContent): boolean {
  // 同一文件组重新打包后，不能复用旧 ZIP 的下载任务。
  const hasTransferHash = a.transferDataHash || b.transferDataHash;
  if (hasTransferHash && !compareHash(a.transferDataHash, b.transferDataHash)) {
    return false;
  }
  // 附件哈希出现或消失时，即使同名同尺寸也要重新下载。
  if ((a.hasData || b.hasData) && Boolean(a.profileHash) !== Boolean(b.profileHash)) {
    return false;
  }
  if (a.profileHash && b.profileHash) {
    return a.type === b.type && compareHash(a.profileHash, b.profileHash);
  }
  return (
    isSameContent(a, b) &&
    a.hasData === b.hasData &&
    (!a.hasData || (a.fileName === b.fileName && a.fileSize === b.fileSize))
  );
}
