import React from 'react';
// @ts-expect-error React Native 的 Jest 依赖提供 renderer，但未附带类型声明。
import TestRenderer, { act } from 'react-test-renderer';
import { nativeZipFiles } from 'native-util';
import { QuickLoadingPage, type QuickLoadingPageProps } from '@/components/QuickLoadingPage';
import { DirectShareReceiveScreen } from '@/screens/DirectShareReceiveScreen';
import { cancelClipboardTransfer, setRemoteClipboard } from '@/services/sync/ClipboardSyncActions';

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/components/QuickLoadingPage', () => ({ QuickLoadingPage: 'LoadingPage' }));
jest.mock('@/services/sync/ClipboardSyncActions', () => ({
  setRemoteClipboard: jest.fn(),
  cancelClipboardTransfer: jest.fn(),
}));
jest.mock('@/services/clipboard/LocalClipboard', () => ({}));
jest.mock('@/utils/fileActions', () => ({}));
jest.mock('@/utils/fileStorage', () => ({ prepareTempFilePath: (name: string) => name }));
jest.mock('native-util', () => ({
  nativeCalculateFileHash: jest.fn().mockResolvedValue('file-hash'),
  nativeZipFiles: jest.fn(),
}));

it('shows archive bytes before upload and clears them while waiting for upload progress', async () => {
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  let root: ReturnType<typeof TestRenderer.create>;
  let finishZip!: () => void;
  jest.mocked(nativeZipFiles).mockReturnValueOnce(
    new Promise((resolve) => {
      finishZip = resolve;
    })
  );
  let finishUpload!: (uploaded: boolean) => void;
  jest.mocked(setRemoteClipboard).mockReturnValueOnce(
    new Promise((resolve) => {
      finishUpload = resolve;
    })
  );
  const progress = { progress: 0.5, bytesTransferred: 1000, totalBytes: 2000 };
  const page = (): QuickLoadingPageProps => root.root.findByType(QuickLoadingPage).props;
  try {
    await act(async () => {
      root = TestRenderer.create(
        <DirectShareReceiveScreen
          shareData={{ type: 'multiple', uris: ['file:///a.bin', 'file:///b.bin'] }}
          onComplete={jest.fn()}
        />
      );
    });
    const onCancel = jest.fn();
    let task!: Promise<void>;
    await act(async () => {
      task = page().task(new AbortController().signal, onCancel);
    });
    expect(page().loadingText).toBe('shareReceive.packingFiles');
    expect(page().progress).toEqual({ ...progress, bytesTransferred: 0, progress: 0 });

    const report = jest.mocked(nativeZipFiles).mock.calls[0][3];
    await act(async () => report?.(progress));
    expect(page().progress).toEqual(progress);

    await act(async () => {
      finishZip();
    });
    expect(setRemoteClipboard).toHaveBeenCalledTimes(1);
    onCancel.mock.calls[0][0]();
    expect(cancelClipboardTransfer).toHaveBeenCalledWith(
      'upload',
      jest.mocked(setRemoteClipboard).mock.calls[0][0]
    );
    expect(page().loadingText).toBe('shareReceive.uploadingFile');
    expect(page().progress).toBeNull();
    await act(async () => {
      finishUpload(true);
      await task;
    });
  } finally {
    await act(async () => root?.unmount());
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

it.each([
  [true, 300],
  [false, undefined],
] as const)('sets the text upload success delay for overlayMode=%s', async (overlayMode, delay) => {
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  let root: ReturnType<typeof TestRenderer.create>;
  try {
    await act(async () => {
      root = TestRenderer.create(
        <DirectShareReceiveScreen
          shareData={{ type: 'text', text: 'selected text' }}
          onComplete={jest.fn()}
          overlayMode={overlayMode}
        />
      );
    });
    expect(root.root.findByType(QuickLoadingPage).props.autoCloseDelayMs).toBe(delay);
  } finally {
    await act(async () => root?.unmount());
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});
