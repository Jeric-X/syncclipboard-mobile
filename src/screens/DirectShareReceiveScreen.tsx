/**
 * Direct Share Receive Screen
 * 处理系统分享入口传递的文字和文件
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ClipboardContent } from '@/types/clipboard';
import { CLIPBOARD_TEMP_DIR } from '@/utils/fileStorage';
import {
  contentFromCopiedFile,
  createContentFromText,
  withGroupContent,
} from '@/utils/clipboard/clipboardContentUtils';
import { createTempFileBatch, type TempFileBatch } from '@/utils/file/createTempFileBatch';
import { throwIfAborted } from '@/utils/async';
import { setRemoteClipboard, cancelClipboardTransfer } from '@/services/sync/ClipboardSyncActions';
import { type QuickTask, QuickLoadingPage } from '@/components/QuickLoadingPage';
import type { ProgressInfo } from 'native-util';
import type { ShareData } from '@/QuickActionApp';

interface DirectShareReceiveScreenProps {
  shareData: ShareData & { fileBatch?: TempFileBatch };
  onComplete: () => void;
  replacementSignal?: AbortSignal;
}

export const DirectShareReceiveScreen: React.FC<DirectShareReceiveScreenProps> = ({
  shareData,
  onComplete,
  replacementSignal,
}) => {
  const { t } = useTranslation();
  const [loadingText, setLoadingText] = useState(() => t('shareReceive.processingFile'));
  const [progress, setProgress] = useState<ProgressInfo | null>(null);
  const [previewText, setPreviewText] = useState<string | undefined>(undefined);
  const [previewImage, setPreviewImage] = useState<string | undefined>(undefined);

  // 已由接收入口接管的附件随请求释放。此处只负责本页面接管的原生暂存文件。
  const localBatch = useRef<TempFileBatch | undefined>(undefined);
  useEffect(
    () => () => {
      void localBatch.current?.dispose();
      localBatch.current = undefined;
    },
    [shareData]
  );

  const task = useCallback<QuickTask>(
    async (signal, onCancel) => {
      // Handle text share
      if (shareData.type === 'text' && shareData.text) {
        setLoadingText(t('shareReceive.uploadingText'));
        setPreviewText(shareData.text.slice(0, 100));
        const textContent = await createContentFromText(shareData.text, { signal });
        onCancel(() => cancelClipboardTransfer('upload', textContent));
        await setRemoteClipboard(textContent, signal);
        return;
      }

      // 等待挂载完成再移动，避免已取消的首次挂载消费暂存文件。
      await Promise.resolve();
      throwIfAborted(signal);
      let fileBatch = shareData.fileBatch ?? localBatch.current;
      if (!fileBatch) {
        const source = getShareFiles(shareData);
        if (!source) {
          throw new Error(t('shareReceive.noContent'));
        }
        fileBatch = createTempFileBatch(source, 'move', CLIPBOARD_TEMP_DIR);
        localBatch.current = fileBatch;
      }
      const { entries } = fileBatch;
      setProgress(null);
      setPreviewText(entries.map(({ fileName }) => fileName).join(', '));
      if (shareData.type === 'multiple') {
        setLoadingText(t('shareReceive.processingMultipleFiles', { count: entries.length }));
      } else {
        setLoadingText(t('shareReceive.uploadingFile'));
        if (shareData.mimeType?.startsWith('image/')) {
          setPreviewImage(entries[0].uri);
        }
      }

      const send = async (content: ClipboardContent) => {
        throwIfAborted(signal);
        setLoadingText(t('shareReceive.uploadingFile'));
        setProgress(null);
        onCancel(() => cancelClipboardTransfer('upload', content));
        await setRemoteClipboard(content, signal, (info) => {
          setProgress(info ?? null);
        });
      };
      await fileBatch.use(signal, async (files) => {
        if (shareData.type !== 'multiple') {
          const { uri, fileName } = files[0];
          return send(await contentFromCopiedFile(uri, fileName, signal));
        }
        // 按分享类型判断，保留同名去重后只剩一项的文件组。
        return withGroupContent(
          files,
          {
            signal,
            onProgress: ({ current, total }) => {
              setLoadingText(t('shareReceive.processingFileProgress', { current, total }));
            },
            onZipProgress: (info) => {
              setLoadingText(t('shareReceive.packingFiles'));
              setProgress(info);
            },
          },
          send
        );
      });
    },
    [shareData, t]
  );

  const showTextUploadConfirmation = shareData.type === 'text';

  return (
    <QuickLoadingPage
      direction="upload"
      task={task}
      replacementSignal={replacementSignal}
      loadingText={loadingText}
      successText={t('shareReceive.success')}
      failureText={t('shareReceive.failed')}
      onComplete={onComplete}
      autoCloseDelayMs={showTextUploadConfirmation ? 300 : undefined}
      progress={progress}
      previewText={previewText}
      previewImage={previewImage}
    />
  );
};

function getShareFiles(data: ShareData) {
  if (data.type === 'file' && data.uri) {
    return { uri: data.uri, fileName: data.fileName || extractFileNameFromUri(data.uri) };
  }
  if (data.type === 'multiple' && data.uris?.length) {
    return data.uris.map((uri, index) => ({
      uri,
      fileName: data.fileNames?.[index] ?? extractFileNameFromUri(uri),
    }));
  }
}

/**
 * Extract file name from URI
 */
function extractFileNameFromUri(uri: string): string {
  try {
    const url = new URL(uri);
    const pathname = url.pathname;
    const fileName = pathname.substring(pathname.lastIndexOf('/') + 1);
    return fileName || `shared_${Date.now()}`;
  } catch {
    return `shared_${Date.now()}`;
  }
}
