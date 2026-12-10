/**
 * Direct Share Receive Screen
 * 处理系统分享入口传递的文字和文件
 */

import React, { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  createContentFromFile,
  createContentFromText,
  createContentFromMultipleFiles,
} from '@/utils/clipboard/clipboardContentUtils';
import { setRemoteClipboard } from '@/services/sync/ClipboardSyncActions';
import { QuickLoadingPage } from '@/components/QuickLoadingPage';
import type { ProgressInfo } from 'native-util';
import type { ShareData } from '@/QuickActionApp';

interface DirectShareReceiveScreenProps {
  shareData: ShareData;
  onComplete: () => void;
  overlayMode?: boolean;
}

export const DirectShareReceiveScreen: React.FC<DirectShareReceiveScreenProps> = ({
  shareData,
  onComplete,
  overlayMode = false,
}) => {
  const { t } = useTranslation();
  const [loadingText, setLoadingText] = useState(() => t('shareReceive.processingFile'));
  const [progress, setProgress] = useState<ProgressInfo | null>(null);
  const [previewText, setPreviewText] = useState<string | undefined>(undefined);
  const [previewImage, setPreviewImage] = useState<string | undefined>(undefined);

  const task = useCallback(
    async (signal: AbortSignal) => {
      // Handle text share
      if (shareData.type === 'text' && shareData.text) {
        setLoadingText(t('shareReceive.uploadingText'));
        setPreviewText(shareData.text.slice(0, 100));
        const textContent = await createContentFromText(shareData.text, { signal });
        await setRemoteClipboard(textContent, signal);
        return;
      }

      // Handle file share
      if (shareData.type === 'file' && shareData.uri) {
        const fileName = shareData.fileName || extractFileNameFromUri(shareData.uri);
        const mimeType = shareData.mimeType || 'application/octet-stream';

        setLoadingText(t('shareReceive.uploadingFile'));
        setPreviewText(fileName);

        // If it's an image, set preview
        if (mimeType.startsWith('image/')) {
          setPreviewImage(shareData.uri);
        }

        const content = await createContentFromFile(shareData.uri, fileName, mimeType, undefined, {
          signal,
        });

        await setRemoteClipboard(content, signal, (info) => {
          setProgress(info ?? null);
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
        await setRemoteClipboard(content, signal, (info) => {
          setProgress(info ?? null);
        });
        return;
      }

      throw new Error(t('shareReceive.noContent'));
    },
    [shareData, t]
  );

  return (
    <QuickLoadingPage
      task={task}
      loadingText={loadingText}
      successText={t('shareReceive.success')}
      failureText={t('shareReceive.failed')}
      onComplete={onComplete}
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
