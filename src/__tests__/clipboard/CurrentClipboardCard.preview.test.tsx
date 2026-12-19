import { act, render, userEvent, fireEvent } from '@testing-library/react-native';
import { hostNode, hostNodes } from '../helpers/renderer';
import { createTheme } from '@/theme';
import { lightColors, darkColors } from '@/theme/colors';
import { createHistoryItem } from '@/types/clipboard';
import { StyleSheet } from 'react-native';
import { shareAsync } from 'expo-sharing';
import { resetSharingState } from 'native-util';
import { saveContentDataToDirectory } from '@/utils/clipboard/clipboardContentUtils';
import type { ProgressInfo } from '@/types/progress';
import { CurrentClipboardCard } from '@/components/CurrentClipboardCard';
import { ClipboardBadge } from '@/components/ClipboardBadge';

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
let mockColors = lightColors;
let mockTemplate = 'blue';
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: { colors: mockColors }, selectedTemplate: { id: mockTemplate } }),
}));
jest.mock('@/stores', () => ({ useSettingsStore: () => ({}) }));
jest.mock('@/stores/messageStore', () => ({ useMessageStore: () => ({}) }));
jest.mock('@/components/ClipboardTypeIcon', () => ({ ClipboardTypeIcon: 'Icon' }));
jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('@/utils', () => ({
  formatFileSize: (bytes: number) => String(bytes),
  isTextInvalid: (value: unknown) => value == null,
}));
jest.mock('expo-sharing', () => ({ shareAsync: jest.fn() }));
jest.mock('native-util', () => ({ resetSharingState: jest.fn() }));
jest.mock('expo-intent-launcher', () => ({}));
jest.mock('@/i18n', () => ({ t: (key: string) => key }));
jest.mock('@/utils/fileActions', () => ({
  ...jest.requireActual('@/utils/fileActions'),
  pickSaveDirectory: async () => 'file:///dest',
}));
jest.mock('@/utils/clipboard/clipboardContentUtils', () => ({
  saveContentDataToDirectory: jest.fn(),
}));

it('首页满一小时后显示时分，跨日保留日期', async () => {
  const timestamp = new Date(2026, 11, 17, 22, 40).getTime();
  jest.useFakeTimers({ now: timestamp + 3_599_999 });
  const screen = await render(
    <CurrentClipboardCard
      clipboard={{ type: 'Text', text: 'example', timestamp, hasData: false }}
      onPreviewImage={jest.fn()}
    />
  );
  try {
    expect(screen.getByText(/common.timeMinutesAgo/)).toBeOnTheScreen();
    await act(async () => jest.advanceTimersByTime(1));
    expect(screen.getByText('22:40')).toBeOnTheScreen();
    await act(async () => jest.advanceTimersByTime(20 * 60_000));
    const date = new Date(timestamp).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
    expect(screen.getByText(date)).toBeOnTheScreen();
  } finally {
    await screen.unmount();
    jest.useRealTimers();
  }
});

it('剪贴板徽标由文本切到图片时外框明确无填充', async () => {
  const card = (type: 'Text' | 'Image') => (
    <ClipboardBadge item={{ type, text: 'example' }} compact />
  );
  const screen = await render(card('Text'));
  await screen.rerender(card('Image'));
  const frame = hostNode(screen, 'RNSVGRect');
  expect(frame.props.fill).toBeNull();
  expect(frame.props.propList).toContain('fill');
});

it('首页横向长图按比例收缩，同一路径换图时不沿用旧比例', async () => {
  const card = (localClipboardHash: string) => (
    <CurrentClipboardCard
      clipboard={{
        type: 'Image',
        text: '',
        fileUri: 'file:///image.png',
        hasData: true,
        localClipboardHash,
      }}
      onPreviewImage={jest.fn()}
    />
  );
  const screen = await render(card('wide'));
  const image = () => hostNode(screen, 'Image');
  const load = (width: number, height: number) =>
    fireEvent(image(), 'load', { nativeEvent: { source: { width, height } } });
  await load(2400, 200);
  expect(image()).toHaveStyle({ width: '100%', maxWidth: '100%', aspectRatio: 12, maxHeight: 210 });
  expect(StyleSheet.flatten(image().props.style).height).toBeUndefined();

  await screen.rerender(card('portrait'));
  expect(image()).not.toHaveStyle({ aspectRatio: 12 });
  await load(600, 1200);
  expect(image()).toHaveStyle({ aspectRatio: 0.5, maxHeight: 210, alignSelf: 'center' });
});

it('远程长文本下载后才可分享，清理残留分享状态后仍发送完整文本附件', async () => {
  const content = { type: 'Text' as const, text: '摘要…', hasData: true, fileName: 'long.txt' };
  const card = (fileUri?: string) => (
    <CurrentClipboardCard isRemote clipboard={{ ...content, fileUri }} onPreviewImage={jest.fn()} />
  );
  const screen = await render(card());
  expect(screen.queryByText('clipboard.share')).toBeNull();
  await screen.rerender(card('file:///long.txt'));
  jest
    .mocked(shareAsync)
    .mockRejectedValueOnce(new Error('Another share request is being processed'));
  jest.mocked(resetSharingState).mockReturnValueOnce(true);
  await fireEvent.press(screen.getByText('clipboard.share'));
  expect(resetSharingState).toHaveBeenCalledTimes(1);
  expect(shareAsync).toHaveBeenCalledTimes(2);
  expect(shareAsync).toHaveBeenLastCalledWith(
    'file:///long.txt',
    expect.objectContaining({ mimeType: 'text/plain', UTI: 'public.plain-text' })
  );
});

it('limits a multiline attachment preview even when omitting an emoji leaves only 200 units', async () => {
  const text = 'a\n'.repeat(98) + 'a...';
  const screen = await render(
    <CurrentClipboardCard
      clipboard={{ type: 'Text', text, hasData: true }}
      onPreviewImage={jest.fn()}
    />
  );
  expect(screen.getByText(text, { normalizer: (value) => value }).props.numberOfLines).toBe(8);
});

it.each([
  [-1, 0, 0, 'common.cancel'],
  [-1, 132, 0, '132 · common.cancel'],
  [0.5, 132, 264, '50%  132 / 264'],
] as const)(
  'renders the Group download control for progress %s and %i bytes',
  async (progress, bytesTransferred, totalBytes, label) => {
    const onCancelAction = jest.fn();
    const screen = await render(
      <CurrentClipboardCard
        clipboard={{
          type: 'Group',
          text: '甲.txt\n乙.txt',
          fileName: 'group.zip',
          hasData: true,
        }}
        isRemote
        acting
        actionProgress={{ progress, bytesTransferred, totalBytes }}
        onAction={jest.fn()}
        onCancelAction={onCancelAction}
        onPreviewImage={jest.fn()}
      />
    );
    const button = screen.getByRole('button', { name: 'common.cancel' });
    expect(button).toHaveStyle({
      backgroundColor: lightColors.recordTagFill,
      height: 43,
      borderRadius: 22,
      overflow: 'hidden',
    });
    const widths = hostNodes(screen, 'View').map(
      (view) => StyleSheet.flatten(view.props.style)?.width
    );
    if (progress >= 0) {
      expect(widths).toContain('50%');
    } else {
      expect(widths).not.toContain('-100%');
    }
    await fireEvent.press(screen.getByText(label, { normalizer: (text) => text }));
    expect(onCancelAction).toHaveBeenCalledTimes(1);
  }
);

it('文件组解压总量未知时不绘制负宽度，进度可计算后显示百分比并能取消', async () => {
  let report!: (info: ProgressInfo) => void;
  let signal!: AbortSignal;
  jest.mocked(saveContentDataToDirectory).mockImplementationOnce(
    (_content, _directory, abortSignal, onProgress) =>
      new Promise<void>((_resolve, reject) => {
        report = onProgress!;
        signal = abortSignal!;
        signal.addEventListener('abort', () =>
          reject(Object.assign(new Error(), { name: 'AbortError' }))
        );
      })
  );
  const screen = await render(
    <CurrentClipboardCard
      clipboard={{ type: 'Group', text: 'a.txt', fileUri: 'file:///group.zip', hasData: true }}
      onPreviewImage={jest.fn()}
    />
  );
  const widths = () =>
    hostNodes(screen, 'View').map((view) => StyleSheet.flatten(view.props.style)?.width);
  await userEvent.press(screen.getByText('clipboard.save'));
  await act(async () => report({ progress: -1, totalBytes: 0, bytesTransferred: 0 }));
  expect(screen.getByText('clipboard.saving')).toBeOnTheScreen();
  expect(widths()).not.toContain('-100%');
  await act(async () => report({ progress: 0.5, totalBytes: 100, bytesTransferred: 50 }));
  expect(widths()).toContain('50%');
  await fireEvent.press(screen.getByText(/50%/));
  expect(signal.aborted).toBe(true);
});

it.each([lightColors, darkColors])(
  '内置蓝色在首页突出复制和传输操作，展示标题和标签 %#',
  async (colors) => {
    mockColors = colors;
    const text = 'https://example.com';
    const clipboard = { type: 'Text' as const, text, hasData: false };
    const record = createHistoryItem({
      ...clipboard,
      title: '设计资料',
      tags: ['设计'],
      profileHash: 'sample',
      timestamp: 1,
    });
    const props = {
      clipboard,
      record,
      onWordPick: jest.fn(),
      onPreviewImage: jest.fn(),
      onAction: jest.fn(),
      onCopy: jest.fn(),
    };
    const screen = await render(<CurrentClipboardCard {...props} />);
    const button = (name: string) => screen.getByRole('button', { name });
    const capsule = { height: 43, borderRadius: 22 };
    const primary = { ...capsule, backgroundColor: colors.recordTagFill };
    try {
      expect(screen.getByText('设计资料')).toBeOnTheScreen();
      expect(screen.getByText('设计')).toBeOnTheScreen();
      expect(button('clipboard.upload')).toHaveStyle(primary);
      expect(screen.getByText('clipboard.upload')).toHaveStyle({ color: colors.recordTag });
      expect(screen.getByText('clipboard.openLink')).toHaveStyle({ color: colors.textSecondary });
      await screen.rerender(<CurrentClipboardCard {...props} isRemote />);
      expect(button('common.copy')).toHaveStyle(primary);
      expect(screen.getByText('clipboard.wordPick')).toHaveStyle({ color: colors.textSecondary });
      await screen.rerender(
        <CurrentClipboardCard
          {...props}
          isRemote
          clipboard={{ ...clipboard, hasData: true, fileName: 'text.txt' }}
        />
      );
      expect(button('clipboard.download')).toHaveStyle(primary);
    } finally {
      mockColors = lightColors;
      await screen.unmount();
    }
  }
);

it.each(['light', 'dark'] as const)('青绿主题同步按钮使用次要按钮填充色（%s）', async (mode) => {
  const { colors } = createTheme(mode, mode, 'teal');
  mockTemplate = 'teal';
  mockColors = colors;
  try {
    const screen = await render(
      <CurrentClipboardCard
        clipboard={{ type: 'Text', text: 'sample', hasData: true }}
        onPreviewImage={jest.fn()}
        onAction={jest.fn()}
      />
    );
    const upload = screen.getByRole('button', { name: 'clipboard.upload' });
    expect(upload).toHaveStyle({ backgroundColor: colors.remoteActionFill });
  } finally {
    mockTemplate = 'blue';
    mockColors = lightColors;
  }
});
