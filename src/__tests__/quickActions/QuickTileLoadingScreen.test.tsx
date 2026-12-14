import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import {
  BackHandler,
  Platform,
  StyleSheet,
  Text,
  ToastAndroid,
  TouchableOpacity,
  TouchableWithoutFeedback,
} from 'react-native';
import { DirectShareReceiveScreen } from '@/screens/DirectShareReceiveScreen';
import { QuickTileLoadingScreen } from '@/screens/QuickTileLoadingScreen';
import { localClipboard } from '@/services/clipboard/LocalClipboard';
import {
  cancelClipboardTransfer,
  fetchRemoteClipboard,
  setLocalClipboardFromRemote,
  setRemoteClipboard,
} from '@/services/sync/ClipboardSyncActions';
import { pickSaveDirectory, saveToGallery } from '@/utils/fileActions';
import { SyncDirection } from '@/types/sync';
import type { ClipboardContent } from '@/types/clipboard';
import {
  createContentFromText,
  saveContentDataToDirectory,
} from '@/utils/clipboard/clipboardContentUtils';
import type { ProgressInfo } from 'native-util';

// 保留真实页面的状态和交互，仅简化底层展示组件，避免原生依赖的冷启动转译占用测试超时预算。
jest.mock('react-native/Libraries/Components/ScrollView/ScrollView', () => ({
  __esModule: true,
  default: 'ScrollView',
}));
jest.mock('react-native/Libraries/Image/Image', () => ({
  __esModule: true,
  default: 'Image',
}));
jest.mock('react-native/Libraries/Components/ActivityIndicator/ActivityIndicator', () => ({
  __esModule: true,
  default: 'ActivityIndicator',
}));
jest.mock('react-native/Libraries/Components/Touchable/TouchableWithoutFeedback', () => ({
  __esModule: true,
  default: 'TouchableWithoutFeedback',
}));
jest.mock('react-native/Libraries/Components/Touchable/TouchableOpacity', () => ({
  __esModule: true,
  default: 'TouchableOpacity',
}));

jest.mock('react-native-feather', () => ({
  Copy: 'Copy',
  ExternalLink: 'ExternalLink',
  Download: 'Download',
  Share: 'Share',
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: mockTranslate }) }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('@/utils/index', () => ({
  isTextInvalid: (text: string) => !text?.trim(),
  formatFileSize: (size: number) => `${size} B`,
}));
jest.mock('@/utils/fileActions', () => ({
  openFile: jest.fn(),
  pickSaveDirectory: jest.fn(),
  shareFile: jest.fn(),
  saveToGallery: jest.fn(),
}));
jest.mock('@/utils/clipboard/clipboardContentUtils', () => ({
  createContentFromText: jest.fn(),
  saveContentDataToDirectory: jest.fn(),
}));
jest.mock('@/services/sync/SyncFileSaveService', () => ({ saveSyncFileToUserPath: jest.fn() }));
jest.mock('@/services/clipboard/sharedUploadFile', () => ({}));
jest.mock('@/services/clipboard/LocalClipboard', () => ({
  localClipboard: { setClipboardContent: jest.fn(), getClipboardContent: jest.fn() },
}));
jest.mock('@/services/sync/ClipboardSyncActions', () => ({
  cancelClipboardTransfer: jest.fn(),
  fetchRemoteClipboard: jest.fn(),
  setLocalClipboardFromRemote: jest.fn(),
  setRemoteClipboard: jest.fn(),
}));

const mockTranslate = (key: string) => key;
const complete = jest.fn();
const testGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
let previousActEnvironment: boolean | undefined;
let previousPlatform: typeof Platform.OS;
let root: TestRenderer.ReactTestRenderer;
let backPress: () => boolean | null | undefined;

const imageContent: ClipboardContent = {
  type: 'Image',
  text: '',
  fileUri: 'file:///cache/image.png',
  fileName: 'image.png',
  timestamp: 1,
  hasData: true,
};

beforeEach(() => {
  jest.clearAllMocks();
  previousPlatform = Platform.OS;
  Platform.OS = 'android';
  previousActEnvironment = testGlobal.IS_REACT_ACT_ENVIRONMENT;
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  jest.mocked(localClipboard.setClipboardContent).mockReset().mockResolvedValue();
  jest.spyOn(ToastAndroid, 'show').mockImplementation(() => {});
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
    backPress = () => handler({ type: 'hardwareBackPress', timeStamp: 0 });
    return { remove: jest.fn() };
  });
});

afterEach(async () => {
  await act(async () => root?.unmount());
  jest.restoreAllMocks();
  Platform.OS = previousPlatform;
  testGlobal.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
  jest.useRealTimers();
});

async function render(content: ClipboardContent, replacementSignal?: AbortSignal) {
  jest.mocked(fetchRemoteClipboard).mockResolvedValue(content);
  jest.mocked(setLocalClipboardFromRemote).mockResolvedValue(content);
  await act(async () => {
    root = TestRenderer.create(
      <QuickTileLoadingScreen
        direction={SyncDirection.Download}
        replacementSignal={replacementSignal}
        onLoadingComplete={complete}
      />
    );
  });
}

function findButton(label: string) {
  return root.root
    .findAllByType(TouchableOpacity)
    .find(
      (node: { props: { accessibilityLabel?: string } }) => node.props.accessibilityLabel === label
    );
}

function button(label: string) {
  const match = findButton(label);
  if (!match) {
    throw new Error(`未找到按钮 ${label}`);
  }
  return match;
}

function buttonLayout(node: TestRenderer.ReactTestInstance) {
  const { width, minWidth, flexBasis, flexGrow, flexDirection } = StyleSheet.flatten(
    node.props.style
  );
  return { width, minWidth, flexBasis, flexGrow, flexDirection };
}

it('分享被同内容快捷上传替换，仅中止旧任务，保留新上传和历史传输', async () => {
  Platform.OS = 'ios';
  const replacement = new AbortController();
  const content: ClipboardContent = { type: 'Text', text: 'same', timestamp: 1, hasData: false };
  jest.mocked(createContentFromText).mockResolvedValueOnce(content);
  jest.mocked(localClipboard.getClipboardContent).mockResolvedValueOnce(content);
  let finish!: (result: boolean) => void;
  jest
    .mocked(setRemoteClipboard)
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    )
    .mockReturnValueOnce(new Promise(() => {}));
  await act(async () => {
    root = TestRenderer.create(
      <DirectShareReceiveScreen
        shareData={{ type: 'text', text: 'same' }}
        replacementSignal={replacement.signal}
        onComplete={complete}
      />
    );
  });
  await act(async () => {
    replacement.abort();
    root.update(
      <QuickTileLoadingScreen
        direction={SyncDirection.Upload}
        replacementSignal={new AbortController().signal}
        onLoadingComplete={complete}
      />
    );
  });
  await act(async () => finish(true));
  const backdrop = root.root.findByType(TouchableWithoutFeedback);
  await act(async () => backdrop.props.onPress());
  const [oldUpload, newUpload] = jest.mocked(setRemoteClipboard).mock.calls;
  expect(oldUpload[1].aborted).toBe(true);
  expect(newUpload[1].aborted).toBe(false);
  expect(cancelClipboardTransfer).not.toHaveBeenCalled();
  expect(complete).not.toHaveBeenCalled();
});

it('替换下载时中止卡片信号，保留独立历史下载，迟到的完成不触发关闭', async () => {
  Platform.OS = 'ios';
  const replacement = new AbortController();
  let finish!: (content: ClipboardContent) => void;
  jest.mocked(setLocalClipboardFromRemote).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  await render(imageContent, replacement.signal);
  const taskSignal = jest.mocked(setLocalClipboardFromRemote).mock.calls[0][1];
  await act(async () => replacement.abort());
  expect(taskSignal?.aborted).toBe(true);
  await act(async () => finish(imageContent));
  expect(complete).not.toHaveBeenCalled();
  expect(JSON.stringify(root.toJSON())).not.toContain('quickTile.imageDownloaded');
  await act(async () => root.unmount());
  expect(cancelClipboardTransfer).not.toHaveBeenCalled();
});

it.each(['完成', '失败'])('传输%s后被替换不会再取消同内容的其他传输', async (outcome) => {
  Platform.OS = 'ios';
  const replacement = new AbortController();
  if (outcome === '失败') {
    jest.mocked(setLocalClipboardFromRemote).mockRejectedValueOnce(new Error('failed'));
  }
  await render(imageContent, replacement.signal);
  await act(async () => replacement.abort());
  expect(cancelClipboardTransfer).not.toHaveBeenCalled();
});

it('卡片被替换后，迟到的目录选择结果不会启动文件保存', async () => {
  Platform.OS = 'ios';
  const replacement = new AbortController();
  let finish!: (uri: string) => void;
  jest.mocked(pickSaveDirectory).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  await render({ ...imageContent, type: 'File' }, replacement.signal);
  await act(async () => {
    void button('clipboard.save').props.onPress();
  });
  await act(async () => {
    replacement.abort();
    root.unmount();
  });
  await act(async () => finish('file:///provider/destination'));
  expect(saveContentDataToDirectory).not.toHaveBeenCalled();
});

it('手动取消后再被替换不会重复取消传输', async () => {
  Platform.OS = 'ios';
  const replacement = new AbortController();
  jest.mocked(setLocalClipboardFromRemote).mockReturnValueOnce(new Promise(() => {}));
  await render(imageContent, replacement.signal);
  await act(async () => {
    root.root.findByType(TouchableOpacity).props.onPress();
    replacement.abort();
  });
  expect(complete).toHaveBeenCalledTimes(1);
  expect(cancelClipboardTransfer).toHaveBeenCalledTimes(1);
  expect(cancelClipboardTransfer).toHaveBeenCalledWith('download', imageContent);
});

it('独立入口普通卸载只中止自己的信号，不触发手动取消', async () => {
  jest.mocked(setLocalClipboardFromRemote).mockReturnValueOnce(new Promise(() => {}));
  await render(imageContent);
  const taskSignal = jest.mocked(setLocalClipboardFromRemote).mock.calls[0][1];
  await act(async () => root.unmount());
  expect(taskSignal?.aborted).toBe(true);
  expect(cancelClipboardTransfer).not.toHaveBeenCalled();
});

it('图片复制完成后才返回；复制期间禁用其他操作、返回和重复点击', async () => {
  let finish!: () => void;
  jest.mocked(localClipboard.setClipboardContent).mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      })
  );
  await render(imageContent);
  const copy = button('quickTile.copyAndReturn');
  expect(copy).toBeDefined();
  let copying!: Promise<void>;
  await act(async () => {
    copying = copy.props.onPress();
    void copy.props.onPress();
  });
  expect(localClipboard.setClipboardContent).toHaveBeenCalledTimes(1);
  expect(localClipboard.setClipboardContent).toHaveBeenCalledWith(imageContent, true);
  expect(complete).not.toHaveBeenCalled();
  expect(button('clipboard.save').props.disabled).toBe(true);
  expect(button('common.back').props.disabled).toBe(true);
  expect(backPress()).toBe(true);
  expect(complete).not.toHaveBeenCalled();
  await act(async () => {
    finish();
    await copying;
  });
  expect(complete).toHaveBeenCalledTimes(1);
  expect(saveToGallery).not.toHaveBeenCalled();
});

it('复制失败保留预览并显示错误，允许重试成功后返回', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest
    .mocked(localClipboard.setClipboardContent)
    .mockRejectedValueOnce(new Error('copy unavailable'));
  await render(imageContent);
  expect(findButton('quickTile.copyAndReturn')).toBeDefined();
  await act(async () => button('quickTile.copyAndReturn').props.onPress());
  expect(complete).not.toHaveBeenCalled();
  expect(JSON.stringify(root.toJSON())).toContain('clipboard.copyFailed');
  expect(button('quickTile.copyAndReturn').props.disabled).toBe(false);
  await act(async () => button('quickTile.copyAndReturn').props.onPress());
  expect(complete).toHaveBeenCalledTimes(1);
});

it('保存期间阻止复制和关闭，保存完成后恢复操作且保留预览', async () => {
  let finish!: () => void;
  jest.mocked(saveToGallery).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      })
  );
  await render(imageContent);
  const saveLayout = buttonLayout(button('clipboard.save'));
  let saving!: Promise<void>;
  await act(async () => {
    saving = button('clipboard.save').props.onPress();
  });
  expect(button('quickTile.copyAndReturn').props.disabled).toBe(true);
  expect(button('common.back').props.disabled).toBe(true);
  expect(buttonLayout(button('clipboard.save'))).toEqual(saveLayout);
  expect(backPress()).toBe(true);
  expect(complete).not.toHaveBeenCalled();
  await act(async () => {
    finish();
    await saving;
  });
  expect(button('quickTile.copyAndReturn').props.disabled).toBe(false);
  expect(button('common.back').props.disabled).toBe(false);
  expect(complete).not.toHaveBeenCalled();
});

it.each(['File', 'Group'] as const)('iOS 取消选目录后可重新保存 %s', async (type) => {
  Platform.OS = 'ios';
  const directory = 'file:///provider/destination';
  jest
    .mocked(pickSaveDirectory)
    .mockImplementationOnce(async (onCancel) => {
      onCancel();
      return null;
    })
    .mockResolvedValueOnce(directory);
  const content = { ...imageContent, type };
  await render(content);
  await act(async () => button('clipboard.save').props.onPress());
  expect(JSON.stringify(root.toJSON())).toContain('history.saveCanceled');
  expect(pickSaveDirectory).toHaveBeenCalledTimes(1);
  expect(saveContentDataToDirectory).not.toHaveBeenCalled();
  expect(button('clipboard.save').props.disabled).toBe(false);
  await act(async () => button('clipboard.save').props.onPress());
  expect(JSON.stringify(root.toJSON())).toContain('quickTile.savedToDevice');
  expect(saveContentDataToDirectory).toHaveBeenCalledWith(
    content,
    directory,
    expect.any(AbortSignal),
    expect.any(Function)
  );
  expect(complete).not.toHaveBeenCalled();
});

it.each(['File', 'Group'] as const)('%s 选择目录后无需等待进度即可取消保存', async (type) => {
  let selectDirectory!: (value: string) => void;
  jest.mocked(pickSaveDirectory).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        selectDirectory = resolve;
      })
  );
  let saveSignal!: AbortSignal;
  let reportProgress!: (info: ProgressInfo) => void;
  jest.mocked(saveContentDataToDirectory).mockImplementationOnce(
    (_content, _uri, signal, onProgress) =>
      new Promise<void>((_resolve, reject) => {
        saveSignal = signal!;
        reportProgress = onProgress!;
        signal!.addEventListener('abort', () =>
          reject(Object.assign(new Error('cancelled'), { name: 'AbortError' }))
        );
      })
  );
  await render({ ...imageContent, type });
  const saveLayout = buttonLayout(button('clipboard.save'));
  let saving!: Promise<void>;
  await act(async () => {
    saving = button('clipboard.save').props.onPress();
  });
  expect(button('clipboard.save').props.disabled).toBe(true);
  expect(buttonLayout(button('clipboard.save'))).toEqual(saveLayout);
  await act(async () => {
    selectDirectory('content://directory');
  });
  expect(button('common.cancel').props.disabled).toBe(false);
  expect(buttonLayout(button('common.cancel'))).toEqual(saveLayout);
  await act(async () => {
    reportProgress({ bytesTransferred: 50, totalBytes: 100, progress: 0.5 });
  });
  expect(buttonLayout(button('common.cancel'))).toEqual(saveLayout);
  expect(
    root.root.findAllByType(Text).some((node) => node.props.children === '50% 50 B / 100 B')
  ).toBe(true);
  expect(findButton('50% 50 B / 100 B')).toBeUndefined();
  await act(async () => {
    button('common.cancel').props.onPress();
    await saving;
  });
  expect(saveSignal.aborted).toBe(true);
  expect(JSON.stringify(root.toJSON())).not.toContain('quickTile.saveFailed');
  expect(button('clipboard.save').props.disabled).toBe(false);
  expect(button('common.back').props.disabled).toBe(false);
  expect(complete).not.toHaveBeenCalled();
});

it('带链接文字通过完整内容复制接口再次复制并返回', async () => {
  jest.useFakeTimers();
  const content: ClipboardContent = {
    type: 'Text',
    text: '说明 https://example.com',
    fileUri: 'file:///cache/full-text.txt',
    hasData: true,
    timestamp: 1,
  };
  await render(content);
  await act(async () => jest.advanceTimersByTime(5000));
  expect(complete).not.toHaveBeenCalled();
  expect(findButton('clipboard.openLink')).toBeDefined();
  expect(findButton('quickTile.copyAndReturn')).toBeDefined();
  await act(async () => button('quickTile.copyAndReturn').props.onPress());
  expect(localClipboard.setClipboardContent).toHaveBeenCalledWith(content, true);
  expect(complete).toHaveBeenCalledTimes(1);
});

it('普通文字复制成功后显示预览和自动返回提示，停留 1.2 秒再关闭', async () => {
  jest.useFakeTimers();
  await render({ type: 'Text', text: '普通文字', timestamp: 1, hasData: false });
  expect(setLocalClipboardFromRemote).toHaveBeenCalled();
  expect(JSON.stringify(root.toJSON())).toContain('普通文字');
  expect(JSON.stringify(root.toJSON())).toContain('quickTile.textCopied');
  expect(JSON.stringify(root.toJSON())).toContain('common.autoReturning');
  expect(findButton('clipboard.open')).toBeUndefined();
  expect(findButton('clipboard.save')).toBeUndefined();
  expect(findButton('common.back')).toBeUndefined();
  expect(complete).not.toHaveBeenCalled();
  await act(async () => jest.advanceTimersByTime(1199));
  expect(complete).not.toHaveBeenCalled();
  await act(async () => jest.advanceTimersByTime(1));
  expect(complete).toHaveBeenCalledTimes(1);
});

it('文字预览提前退出后清理自动关闭定时器', async () => {
  jest.useFakeTimers();
  await render({ type: 'Text', text: '普通文字', timestamp: 1, hasData: false });
  await act(async () => root.unmount());
  await act(async () => jest.advanceTimersByTime(5000));
  expect(complete).not.toHaveBeenCalled();
});

it.each(['File', 'Group'] as const)('%s 不显示图片复制操作，保留对应文件操作', async (type) => {
  await render({ ...imageContent, type });
  expect(findButton('quickTile.copyAndReturn')).toBeUndefined();
  expect(findButton('clipboard.save')).toBeDefined();
  expect(Boolean(findButton('clipboard.open'))).toBe(type === 'File');
  expect(Boolean(findButton('clipboard.share'))).toBe(type === 'File');
  expect(complete).not.toHaveBeenCalled();
});

it.each(['ios', 'android'] as const)(
  '%s 在保存状态行显示相册错误，重试成功后更新提示',
  async (platform) => {
    Platform.OS = platform;
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.mocked(saveToGallery).mockRejectedValueOnce(new Error('photo access denied'));
    await render(imageContent);
    await act(async () => button('clipboard.save').props.onPress());
    const card = JSON.stringify(root.toJSON());
    const errorText = 'quickTile.saveFailed: photo access denied';
    expect(card).toContain(errorText);
    expect(card.indexOf(errorText)).toBeGreaterThan(card.indexOf('clipboard.save'));
    expect(card.indexOf(errorText)).toBeLessThan(card.indexOf('common.back'));
    let finish!: () => void;
    let saving!: Promise<void>;
    jest.mocked(saveToGallery).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    await act(async () => {
      saving = button('clipboard.save').props.onPress();
    });
    expect(JSON.stringify(root.toJSON())).not.toContain(errorText);
    expect(JSON.stringify(root.toJSON())).toContain('clipboard.saving');
    await act(async () => {
      finish();
      await saving;
    });
    expect(JSON.stringify(root.toJSON())).toContain('clipboard.savedToGallery');
    expect(ToastAndroid.show).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  }
);

it.each(['ios', 'android'] as const)('%s 在结果卡显示目录写入失败，允许重试', async (platform) => {
  Platform.OS = platform;
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.mocked(pickSaveDirectory).mockResolvedValueOnce('file:///provider/destination');
  jest.mocked(saveContentDataToDirectory).mockRejectedValueOnce(new Error('disk full'));
  await render({ ...imageContent, type: 'File' });
  await act(async () => button('clipboard.save').props.onPress());
  expect(JSON.stringify(root.toJSON())).toContain('quickTile.saveFailed: disk full');
  expect(button('clipboard.save').props.disabled).toBe(false);
  expect(ToastAndroid.show).not.toHaveBeenCalled();
});
