import React from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
// @ts-expect-error React Native 的 Jest 依赖提供 renderer，但未附带类型声明。
import TestRenderer, { act } from 'react-test-renderer';
import { saveContentDataToDirectory } from '@/utils/clipboard/clipboardContentUtils';
import type { ProgressInfo } from '@/types/progress';
import { CurrentClipboardCard } from '@/components/CurrentClipboardCard';

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('@/stores', () => ({ useSettingsStore: () => ({}) }));
jest.mock('@/stores/messageStore', () => ({ useMessageStore: () => ({}) }));
jest.mock('@/components/ClipboardTypeIcon', () => ({ ClipboardTypeIcon: 'Icon' }));
jest.mock('@/utils', () => ({ formatFileSize: (bytes: number) => String(bytes) }));
jest.mock('@/utils/fileActions', () => ({ pickSaveDirectory: async () => 'file:///dest' }));
jest.mock('@/utils/clipboard/clipboardContentUtils', () => ({
  saveContentDataToDirectory: jest.fn(),
}));

it('limits a multiline attachment preview even when omitting an emoji leaves only 200 units', async () => {
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  const text = 'a\n'.repeat(98) + 'a...';
  let screen: ReturnType<typeof TestRenderer.create>;
  try {
    await act(async () => {
      screen = TestRenderer.create(
        <CurrentClipboardCard
          clipboard={{ type: 'Text', text, hasData: true }}
          onPreviewImage={jest.fn()}
        />
      );
    });
    expect(screen.root.findByProps({ children: text }).props.numberOfLines).toBe(8);
  } finally {
    await act(async () => screen?.unmount());
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

it.each([
  [-1, 0, 0, 'common.cancel'],
  [-1, 132, 0, '132 · common.cancel'],
  [0.5, 132, 264, '50%  132 / 264'],
] as const)(
  'renders the Group download control for progress %s and %i bytes',
  async (progress, bytesTransferred, totalBytes, label) => {
    const onCancelAction = jest.fn();
    const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previous = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = true;
    let screen: ReturnType<typeof TestRenderer.create>;
    try {
      await act(async () => {
        screen = TestRenderer.create(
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
      });
      const button = screen.root.findByType(TouchableOpacity);
      expect(button.findByProps({ children: label })).toBeDefined();
      button.props.onPress();
      expect(onCancelAction).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => screen?.unmount());
      env.IS_REACT_ACT_ENVIRONMENT = previous;
    }
  }
);

it('文件组解压总量未知时不绘制负宽度，进度可计算后显示百分比并能取消', async () => {
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  let screen: ReturnType<typeof TestRenderer.create>;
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
  try {
    await act(async () => {
      screen = TestRenderer.create(
        <CurrentClipboardCard
          clipboard={{ type: 'Group', text: 'a.txt', fileUri: 'file:///group.zip', hasData: true }}
          onPreviewImage={jest.fn()}
        />
      );
    });
    const button = () => screen.root.findByType(TouchableOpacity);
    const widths = () =>
      button()
        .findAllByType(View)
        .map(
          (view: React.ReactElement<React.ComponentProps<typeof View>>) =>
            StyleSheet.flatten(view.props.style)?.width
        );
    await act(async () => {
      void button().props.onPress();
    });
    await act(async () => report({ progress: -1, totalBytes: 0, bytesTransferred: 0 }));
    expect(button().findByProps({ children: 'clipboard.saving' })).toBeDefined();
    expect(widths()).not.toContain('-100%');
    await act(async () => report({ progress: 0.5, totalBytes: 100, bytesTransferred: 50 }));
    expect(widths()).toContain('50%');
    await act(async () => button().props.onPress());
    expect(signal.aborted).toBe(true);
  } finally {
    await act(async () => screen?.unmount());
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});
