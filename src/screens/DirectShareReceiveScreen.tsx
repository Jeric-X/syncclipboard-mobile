/**
 * Direct Share Receive Screen
 * 处理系统分享入口传递的文字和文件
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  createContentFromText,
  createContentFromMultipleFiles,
} from '@/utils/clipboard/clipboardContentUtils';
import { SharedUploadFile } from '@/services/clipboard/sharedUploadFile';
import { setRemoteClipboard, cancelClipboardTransfer } from '@/services/sync/ClipboardSyncActions';
import { type QuickTask, QuickLoadingPage } from '@/components/QuickLoadingPage';
import type { ProgressInfo } from 'native-util';
import type { ShareData } from '@/QuickActionApp';

interface DirectShareReceiveScreenProps {
  shareData: ShareData;
  onComplete: () => void;
  overlayMode?: boolean;
  replacementSignal?: AbortSignal;
}

export const DirectShareReceiveScreen: React.FC<DirectShareReceiveScreenProps> = ({
  shareData,
  onComplete,
  overlayMode = false,
  replacementSignal,
}) => {
  const { t } = useTranslation();
  const [loadingText, setLoadingText] = useState(() => t('shareReceive.processingFile'));
  const [progress, setProgress] = useState<ProgressInfo | null>(null);
  const [previewText, setPreviewText] = useState<string | undefined>(undefined);
  const [previewImage, setPreviewImage] = useState<string | undefined>(undefined);

  const sharedFile = useMemo(() => {
    if (shareData.type === 'file' && shareData.uri) {
      const name = shareData.fileName || extractFileNameFromUri(shareData.uri);
      return new SharedUploadFile(shareData.uri, name);
    }
    return null;
  }, [shareData]);

  useEffect(
    () => () => {
      void sharedFile?.dispose();
    },
    [sharedFile]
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

      // Handle file share
      if (sharedFile) {
        const mimeType = shareData.mimeType || 'application/octet-stream';

        setProgress(null);
        setLoadingText(t('shareReceive.uploadingFile'));
        setPreviewText(sharedFile.fileName);

        // If it's an image, set preview
        if (mimeType.startsWith('image/')) {
          setPreviewImage((previous) => previous ?? shareData.uri);
        }

        await sharedFile.use(signal, async (content) => {
          if (mimeType.startsWith('image/')) {
            setPreviewImage(content.fileUri);
          }
          onCancel(() => cancelClipboardTransfer('upload', content));
          await setRemoteClipboard(content, signal, (info) => {
            setProgress(info ?? null);
          });
        });
        return;
      }

      // Handle multiple files — create Group content from all files
      if (shareData.type === 'multiple' && shareData.uris && shareData.uris.length > 0) {
        const entries = shareData.uris.map((uri, i) => ({
          uri,
          fileName: shareData.fileNames?.[i] ?? extractFileNameFromUri(uri),
        }));

        const fileListText = entries.map((e) => e.fileName).join(', ');
        setLoadingText(t('shareReceive.processingMultipleFiles', { count: entries.length }));
        setPreviewText(fileListText);
        setProgress(null);

        const content = await createContentFromMultipleFiles(entries, {
          signal,
          onProgress: ({ current, total }) => {
            setLoadingText(t('shareReceive.processingFileProgress', { current, total }));
          },
          onZipProgress: (info) => {
            setLoadingText(t('shareReceive.packingFiles'));
            setProgress(info);
          },
        });

        setLoadingText(t('shareReceive.uploadingFile'));
        setProgress(null);
        onCancel(() => cancelClipboardTransfer('upload', content));
        await setRemoteClipboard(content, signal, (info) => {
          setProgress(info ?? null);
        });
        return;
      }

      throw new Error(t('shareReceive.noContent'));
    },
    [shareData, sharedFile, t]
  );

  const showTextUploadConfirmation = overlayMode && shareData.type === 'text';

  return (
    <QuickLoadingPage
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
      overlayMode={overlayMode}
    />
  );
};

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
