/**
 * Clipboard Manager
 * 剪贴板管理器 - 处理剪贴板读写操作
 */

import { textSyncBaseline } from '../sync/TextSyncBaseline';
import * as Clipboard from 'expo-clipboard';
import { graphemeSegments } from 'unicode-segmenter/grapheme';
import * as ClipboardProxy from '@/utils/clipboardProxy';
import * as FileSystem from 'expo-file-system';
import { ClipboardContent } from '@/types';
import { isLocalFileReady } from '@/types/clipboard';
import { calculateTextHash, calculateTextHashAndSize, calculateFileHash } from '@/utils/hash';
import { abortError } from '@/utils/async';
import { isTextInvalid } from '@/utils/index';
import { historyStorage, recordedAttachmentUri } from '../../storage/HistoryStorage';
import {
  prepareTempFilePath,
  CLIPBOARD_TEMP_DIR,
  getLongTextCacheDirectory,
} from '@/utils/fileStorage';
import { getExtensionFromMimeType, getSingleFileProfileType } from '@/utils/clipboard/convert';
import { getExistingFile } from '@/utils/fileActions';
import { nativeSetClipboardImageFromFile } from 'native-util';
import i18n from '@/i18n';
import { measureStartup } from '@/services/StartupTiming';

/** 超过此字符数时，本机剪贴板将文本保存为附件。 */
const TEXT_STORAGE_THRESHOLD = 1000;
const TEXT_PREVIEW_MAX_LENGTH = 200;

/** 预览最多取 200 个 UTF-16 码元，避免截断代理对和组合 emoji。 */
function previewText(text: string): string {
  if (text.length <= TEXT_PREVIEW_MAX_LENGTH) {
    return text;
  }
  // 额外查看一个完整码点，判断边界处的字素是否仍在延续。
  const prefix = text.slice(0, TEXT_PREVIEW_MAX_LENGTH + 2);
  let end = 0;
  for (const { index } of graphemeSegments(prefix)) {
    if (index > TEXT_PREVIEW_MAX_LENGTH) {
      break;
    }
    end = index;
  }
  return text.slice(0, end) + '...';
}

/** 长文本与按原名保存的普通附件分目录，避免同名文件相互覆盖。 */
function cacheLongText(text: string, fileName: string, byteLength: number): FileSystem.File {
  const file = new FileSystem.File(getLongTextCacheDirectory(), fileName);
  if (file.exists && file.size === byteLength) {
    return file;
  }

  const bytes = new TextEncoder().encode(text);
  file.write(bytes);
  if (file.size !== bytes.length) {
    throw new Error('Incomplete long text cache write');
  }
  return file;
}

/**
 * 剪贴板复制生命周期回调，由外部模块（如 ClipboardMonitor）注册
 */
export interface CopyLifecycleCallbacks {
  /** 复制开始前调用（暂停剪贴板监控） */
  onBeforeCopy: () => void | Promise<void>;
  /** 复制结束后调用，无论成功与否（恢复剪贴板监控） */
  onAfterCopy: (written?: ClipboardContent) => void | Promise<void>;
}

/**
 * 剪贴板管理器类
 */
export class LocalClipboard {
  private copyVersion = 0;
  private lastCopiedImage: { profileHash: string; localClipboardHash: string } | null = null;
  private copyLifecycleCallbacks: CopyLifecycleCallbacks | null = null;
  private remoteCopiedCallback: ((content: ClipboardContent) => void) | null = null;

  /**
   * 注册复制生命周期回调（由 ClipboardMonitor 调用）
   */
  registerCopyLifecycleCallbacks(callbacks: CopyLifecycleCallbacks): void {
    this.copyLifecycleCallbacks = callbacks;
  }

  registerRemoteCopiedCallback(callback: ((content: ClipboardContent) => void) | null): void {
    this.remoteCopiedCallback = callback;
  }

  /**
   * 获取当前剪贴板内容
   */
  async getClipboardContent(): Promise<ClipboardContent | null> {
    try {
      // 先检查文本类型，避免 Android 将图片 URI 强制转换成文字并重新上传。
      const hasText = await measureStartup('local.hasText', () => ClipboardProxy.hasStringAsync());
      if (hasText) {
        const text = await measureStartup('local.readSystemText', () =>
          ClipboardProxy.getStringAsync()
        );
        if (text && text.length > 0) {
          return await measureStartup('local.buildTextContent', () =>
            this.getTextContentFromString(text)
          );
        }
      }

      // If no text, check for image
      const hasImage = await measureStartup('local.hasImage', () => ClipboardProxy.hasImageAsync());
      if (hasImage) {
        return await measureStartup('local.buildImageContent', () => this.getImageContent());
      }

      // 没有内容
      return null;
    } catch (error) {
      console.error('[ClipboardManager] Failed to get clipboard content:', error);
      return null;
    }
  }

  /**
   * 获取文本内容（从已获取的文本字符串构建）
   */
  async getTextContentFromString(text: string, signal?: AbortSignal): Promise<ClipboardContent> {
    const { hash: profileHash, byteLength } = await measureStartup('local.textHash', () =>
      calculateTextHashAndSize(text, signal)
    );
    const timestamp = Date.now();

    // 步骤1: 根据 profileHash 查询历史记录
    const historyItem = await measureStartup('local.historyLookup', () =>
      historyStorage.getItem(profileHash)
    );
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    if (historyItem?.type === 'Text' && isLocalFileReady(historyItem)) {
      // 如果历史记录有外部文件，验证文件是否存在
      if (historyItem.hasData && historyItem.dataName) {
        const historyFile = getExistingFile(historyItem.fileUri);

        if (historyFile) {
          // 使用历史记录中的文件信息
          return {
            type: 'Text',
            text: historyItem.text || previewText(text),
            fileUri: historyFile.uri,
            fileName: historyItem.dataName,
            fileSize: historyItem.size || text.length,
            profileHash: historyItem.profileHash,
            localClipboardHash: historyItem.profileHash, // 文本类型，两者相同
            hasData: true,
            timestamp,
          };
        }
      } else if (!historyItem.hasData) {
        // 直接沿用历史记录中的内联文本
        return {
          type: 'Text',
          text: historyItem.text || text,
          fileSize: historyItem.size || text.length,
          profileHash: historyItem.profileHash,
          localClipboardHash: historyItem.profileHash,
          hasData: false,
          timestamp,
        };
      }
    }

    // 如果文本长度超过阈值，保存为文件
    if (text.length > TEXT_STORAGE_THRESHOLD) {
      try {
        // 生成文件名
        const fileName = `${profileHash}.txt`;
        const tempFile = cacheLongText(text, fileName, byteLength);

        return {
          type: 'Text',
          text: previewText(text), // 只保存预览文本在内存中
          fileUri: tempFile.uri, // 文件路径
          fileName: fileName,
          fileSize: text.length,
          profileHash,
          localClipboardHash: profileHash, // 文本类型，profileHash 和 localClipboardHash 相同
          hasData: true, // 标记有外部文件
          timestamp,
        };
      } catch (error) {
        console.error('[ClipboardManager] Failed to save text to file:', error);
        // 出错时降级为普通文本处理
      }
    }

    // 短文本或保存失败时，直接返回
    return {
      type: 'Text',
      text,
      fileSize: text.length, // 设置文字数量
      profileHash,
      localClipboardHash: profileHash,
      hasData: false, // 短文本没有外部文件
      timestamp,
    };
  }

  /**
   * 获取图片内容
   * @param createTempFile 是否创建临时文件
   */
  private async getImageContent(): Promise<ClipboardContent> {
    try {
      const timestamp = Date.now();
      const { File } = FileSystem;

      // ========== 阶段1: Native 侧直接将剪贴板图片写入临时目录（不经过 JS 内存） ==========
      // Native 侧根据 mimeType 自动确定文件扩展名
      if (!CLIPBOARD_TEMP_DIR.exists) {
        CLIPBOARD_TEMP_DIR.create();
      }
      const saved = await ClipboardProxy.saveImageToFileAsync(CLIPBOARD_TEMP_DIR.uri);
      if (!saved) {
        throw new Error('No image data in clipboard');
      }
      const randomTempFilePath = saved.filePath;
      const imageExt = saved.fileExtension ?? getExtensionFromMimeType(saved.mimeType);

      // ========== 阶段2: 从文件计算 localClipboardHash ==========
      const localClipboardHash = await calculateFileHash(randomTempFilePath);

      // 将随机命名的临时文件重命名为基于 hash 的确定性名称（便于去重）
      const hashTempFileName = `${localClipboardHash.substring(0, 16)}.${imageExt}`;
      const profileType = getSingleFileProfileType(hashTempFileName);
      let tempFilePath = prepareTempFilePath(hashTempFileName);
      const hashTempFile = new File(tempFilePath);
      if (hashTempFile.exists) {
        // 已有同内容文件，删除随机临时文件
        try {
          new File(randomTempFilePath).delete();
        } catch {}
      } else {
        // 重命名为 hash 命名
        try {
          new File(randomTempFilePath).move(hashTempFile);
        } catch {
          tempFilePath = randomTempFilePath;
        }
      }

      // ========== 阶段3: 基于文件进行后续操作 ==========

      // 根据 localClipboardHash 查询历史记录
      // 相同字节可对应不同文件名，程序内复制时优先保留用户选择的记录。
      let historyItem =
        this.lastCopiedImage?.localClipboardHash === localClipboardHash
          ? await historyStorage.getItem(this.lastCopiedImage.profileHash)
          : null;
      const selectedFile = recordedAttachmentUri(historyItem, profileType);
      if (
        !selectedFile ||
        historyItem?.isDeleted ||
        historyItem?.localClipboardHash !== localClipboardHash
      ) {
        historyItem = await historyStorage.getItemByLocalHash(
          localClipboardHash,
          undefined,
          profileType
        );
      }

      if (historyItem?.type === profileType && historyItem.dataName) {
        const historyFile = getExistingFile(historyItem.fileUri);
        if (historyFile) {
          return {
            type: profileType,
            text: historyItem.dataName,
            fileUri: historyFile.uri,
            fileName: historyItem.dataName,
            fileSize: historyFile.size,
            profileHash: historyItem.profileHash,
            localClipboardHash,
            hasData: true,
            timestamp,
          };
        }
      }

      // 历史记录中没有找到，使用临时文件
      const tempFile = new File(tempFilePath);
      const fileUri = tempFile.uri;
      const fileSize = tempFile.size;

      // 根据服务器规则计算 profileHash
      const combinedString = `${hashTempFileName}|${localClipboardHash.toUpperCase()}`;
      const profileHash = await calculateTextHash(combinedString);

      return {
        type: profileType,
        text: hashTempFileName,
        fileUri,
        fileName: hashTempFileName,
        fileSize,
        profileHash,
        localClipboardHash,
        hasData: true,
        timestamp,
      };
    } catch (error) {
      console.error('[ClipboardManager] Failed to get image:', error);
      throw new Error('Failed to get image from clipboard');
    }
  }

  /**
   * 设置文本到剪贴板
   */
  private async readTextFromFileUri(fileUri: string): Promise<string> {
    try {
      const file = new FileSystem.File(fileUri);
      return await file.text();
    } catch (fileSystemError) {
      console.warn('[ClipboardManager] Failed to read text via File API:', fileSystemError);

      const response = await fetch(fileUri);
      return await response.text();
    }
  }

  /** App 内复制的文本沿用同一套写入及通知流程。 */
  async copyText(text: string): Promise<void> {
    await this.setClipboardContent({ type: 'Text', text, hasData: false });
  }

  async setTextContent(
    content: ClipboardContent,
    signal?: AbortSignal,
    requireFullText = false
  ): Promise<ClipboardContent | undefined> {
    let text = content.text;
    let readFullText = false;
    if (content.type === 'Text' && content.fileUri && content.hasData) {
      try {
        text = await this.readTextFromFileUri(content.fileUri);
        readFullText = true;
        console.log(
          `[ClipboardManager] Read complete text from file for profileHash: ${content.profileHash}, length: ${text.length}`
        );
      } catch (error) {
        console.error('[ClipboardManager] Failed to read text file:', error);
        if (isTextInvalid(content.text)) {
          throw new Error(i18n.t('error.cannotReadFullText'));
        }
        // fallback to preview text
      }
      if (signal?.aborted) {
        throw abortError();
      }
    }
    if (requireFullText && content.hasData && !readFullText) {
      throw new Error(i18n.t('error.cannotReadFullText'));
    }
    try {
      if (isTextInvalid(text)) {
        return;
      }
      if (signal?.aborted) {
        throw abortError();
      }
      if ((await Clipboard.setStringAsync(text!)) === false)
        throw new Error(i18n.t('clipboard.copyFailed'));
      if (content.profileHash && (!content.hasData || readFullText)) return content;
      return { type: 'Text', text, hasData: false };
    } catch (error) {
      console.error('[ClipboardManager] Failed to set text content:', error);

      // 保留原始错误信息，特别是 TransactionTooLargeException
      if (error instanceof Error) {
        throw error; // 直接抛出原始错误，保留详细信息
      }
      throw new Error('Failed to set text to clipboard');
    }
  }

  /**
   * 设置图片到剪贴板
   */
  async setImageContent(imageUri: string): Promise<void> {
    try {
      // 直接通过 native 将文件设置到系统剪贴板（不经过 JS 内存/base64）
      const success = await nativeSetClipboardImageFromFile(imageUri);
      if (!success) {
        throw new Error('Native setClipboardImageFromFile returned false');
      }
    } catch (error) {
      console.error('[ClipboardManager] Failed to set image content:', error);
      throw new Error('Failed to set image to clipboard');
    }
  }

  private async getWrittenContent(
    content: ClipboardContent
  ): Promise<ClipboardContent | undefined> {
    const version = ++this.copyVersion;
    const timestamp = Date.now();
    if (content.type === 'Text' && !content.hasData && !content.text) return;
    if (
      content.type === 'Text' &&
      (!content.profileHash || (!content.hasData && content.text.length > TEXT_STORAGE_THRESHOLD))
    ) {
      try {
        content = await this.getTextContentFromString(content.text);
      } catch (error) {
        console.warn('[LocalClipboard] Failed to load copied text metadata:', error);
        return;
      }
      if (version !== this.copyVersion) return;
    }
    return { ...content, timestamp };
  }

  /**
   * 设置剪贴板内容。写入期间自动暂停剪贴板监听，完成后恢复并立即触发一次检查。
   * 写入失败时直接抛出异常，由调用方处理。
   */
  async setClipboardContent(
    content: ClipboardContent,
    isFromRemote = false,
    textReadSignal?: AbortSignal,
    confirmRemote = false
  ): Promise<void> {
    if (isFromRemote && content.type === 'Text') {
      await textSyncBaseline.write(
        () => this.writeClipboard(content, true, textReadSignal),
        (written) => {
          if (!confirmRemote) {
            return undefined;
          }
          const fullText = content.profileHash && written?.profileHash === content.profileHash;
          if (content.hasData && !fullText) {
            return undefined;
          }
          return written;
        },
        textReadSignal,
        'local',
        content
      );
      return;
    }
    await this.writeClipboard(content, isFromRemote, textReadSignal);
  }

  private async writeClipboard(
    content: ClipboardContent,
    isFromRemote: boolean,
    textReadSignal?: AbortSignal
  ) {
    let written: ClipboardContent | undefined;
    await this.copyLifecycleCallbacks?.onBeforeCopy();
    try {
      switch (content.type) {
        case 'Text':
          written = await this.setTextContent(content, textReadSignal, isFromRemote);
          break;

        case 'Image': {
          const file = getExistingFile(content.fileUri);
          if (!file) {
            throw new Error(i18n.t('history.localFileNotFound'));
          }
          // 旧记录可能没有文件字节哈希；恢复监听前补齐，使读回图片能沿用原记录身份。
          const localClipboardHash = await calculateFileHash(file.uri);
          if (content.profileHash) {
            const item = await historyStorage.getItem(content.profileHash);
            if (item && item.localClipboardHash !== localClipboardHash) {
              await historyStorage.updateItem(content.profileHash, { localClipboardHash });
            }
          }
          await this.setImageContent(file.uri);
          this.lastCopiedImage = content.profileHash
            ? { profileHash: content.profileHash, localClipboardHash }
            : null;
          written = { ...content, localClipboardHash };
          break;
        }

        case 'File':
        case 'Group':
        default:
          throw new Error(`Unsupported clipboard type: ${content.type}`);
      }
      if (written) written = await this.getWrittenContent(written);
      if (isFromRemote && written) {
        this.remoteCopiedCallback?.(written);
      }
      return written;
    } finally {
      await this.copyLifecycleCallbacks?.onAfterCopy(written);
    }
  }

  /**
   * 清空剪贴板
   */
  async clearClipboard(): Promise<void> {
    try {
      await Clipboard.setStringAsync('');
    } catch (error) {
      console.error('[ClipboardManager] Failed to clear clipboard:', error);
      throw new Error('Failed to clear clipboard');
    }
  }
}

// 导出单例
export const localClipboard = new LocalClipboard();
