import React from 'react';
import { TouchableOpacity } from 'react-native';
// @ts-expect-error React Native 的 Jest 依赖提供 renderer，但未附带类型声明。
import TestRenderer, { act } from 'react-test-renderer';
import { CurrentClipboardCard } from '@/components/CurrentClipboardCard';

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('@/stores', () => ({ useSettingsStore: () => ({}) }));
jest.mock('@/stores/messageStore', () => ({ useMessageStore: () => ({}) }));
jest.mock('@/components/ClipboardTypeIcon', () => ({ ClipboardTypeIcon: 'Icon' }));
jest.mock('@/utils', () => ({ formatFileSize: (bytes: number) => String(bytes) }));
jest.mock('@/utils/fileActions', () => ({}));
jest.mock('@/utils/clipboard/clipboardContentUtils', () => ({}));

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
