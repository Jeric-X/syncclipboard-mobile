import React from 'react';
// @ts-expect-error React Native 的 Jest 依赖提供 renderer，但未附带类型声明。
import TestRenderer, { act } from 'react-test-renderer';
import { Alert, TextInput, TouchableOpacity } from 'react-native';
import { ServerEditorScreen } from '@/screens/settings/ServerEditorScreen';

let mockFocused = true;
type RemoveCallback = (event: { data: { action: typeof action } }) => void;
let mockPreventRemove: RemoveCallback | undefined;
jest.mock('@react-navigation/native', () => ({
  useIsFocused: () => mockFocused,
  usePreventRemove: (enabled: boolean, callback: RemoveCallback) => {
    mockPreventRemove = enabled ? callback : undefined;
  },
}));
jest.mock('@react-navigation/elements', () => ({ useHeaderHeight: () => 44 }));
jest.mock('@/services/ConfigService', () => ({
  get configService() {
    return mockService;
  },
}));
const mockTestConnection = jest.fn();
jest.mock('@/services', () => ({
  createClientFromConfig: () => ({ testConnection: mockTestConnection }),
}));
jest.mock('@/stores', () => ({ useSettingsStore: { getState: () => mockStore } }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const mockStore = {
  config: {
    servers: [{ id: 'example', type: 'webdav', name: 'Original', url: 'https://example.test' }],
  },
};
const mockService = {
  getConfig: async () => mockStore.config,
  updateServer: jest.fn(),
};
const action = { type: 'GO_BACK' };
const navigation = {
  isFocused: () => true,
  setOptions: jest.fn(),
  getState: () => ({ routes: [{ key: 'editor' }] }),
  dispatch: jest.fn(),
  popTo: jest.fn(),
};
let root: ReturnType<typeof TestRenderer.create>;

function attemptExit() {
  mockPreventRemove?.({ data: { action } });
  return !!mockPreventRemove;
}

async function mountEditor(editing: boolean) {
  const props = {
    navigation,
    route: {
      key: 'editor',
      name: 'ServerEditor',
      params: editing ? { serverId: 'example' } : undefined,
    },
  } as unknown as React.ComponentProps<typeof ServerEditorScreen>;
  await act(async () => {
    root = TestRenderer.create(<ServerEditorScreen {...props} />);
  });
}

function nameField() {
  return root.root.findAllByType(TextInput)[0];
}

beforeEach(() => {
  mockFocused = true;
  jest.clearAllMocks();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(async () => {
  await act(async () => root?.unmount());
  jest.restoreAllMocks();
});

it.each([false, true])(
  '仅在草稿有修改时询问，继续编辑保留草稿，放弃重放返回动作（编辑：%s）',
  async (editing) => {
    await mountEditor(editing);
    const originalName = nameField().props.value;
    expect(attemptExit()).toBe(false);
    await act(async () => nameField().props.onChangeText('Draft'));
    expect(attemptExit()).toBe(true);
    const buttons = jest.mocked(Alert.alert).mock.lastCall?.[2];
    expect(buttons?.find((button) => button.style === 'cancel')).toBeDefined();
    buttons?.find((button) => button.style === 'cancel')?.onPress?.();
    expect(navigation.dispatch).not.toHaveBeenCalled();
    expect(nameField().props.value).toBe('Draft');
    await act(async () => nameField().props.onChangeText(originalName));
    expect(attemptExit()).toBe(false);
    await act(async () => nameField().props.onChangeText('Discard'));
    expect(attemptExit()).toBe(true);
    jest
      .mocked(Alert.alert)
      .mock.lastCall?.[2]?.find((button) => button.style === 'destructive')
      ?.onPress?.();
    expect(navigation.dispatch).toHaveBeenCalledWith(action);
    expect(mockService.updateServer).not.toHaveBeenCalled();
  }
);

it('保存失败继续保护草稿，成功后直接返回', async () => {
  await mountEditor(true);
  await act(async () => nameField().props.onChangeText('Saved'));
  const pressSave = () => navigation.setOptions.mock.lastCall?.[0].headerRight().props.onPress();
  mockService.updateServer.mockRejectedValueOnce(new Error('Save failed'));
  await act(async () => pressSave());
  expect(navigation.popTo).not.toHaveBeenCalled();
  expect(attemptExit()).toBe(true);
  navigation.popTo.mockImplementationOnce(() => expect(attemptExit()).toBe(false));
  await act(async () => pressSave());
  expect(navigation.popTo).toHaveBeenCalledTimes(1);
});

it('保存等待期间锁定输入，失败后允许继续编辑', async () => {
  await mountEditor(true);
  let rejectSave!: (error: Error) => void;
  mockService.updateServer.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        rejectSave = reject;
      })
  );
  await act(async () => navigation.setOptions.mock.lastCall?.[0].headerRight().props.onPress());
  expect(nameField().props.editable).toBe(false);
  expect(attemptExit()).toBe(true);
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(navigation.dispatch).not.toHaveBeenCalled();
  await act(async () => rejectSave(new Error('offline')));
  expect(nameField().props.editable).toBe(true);
});

it('切换标签页取消连接测试，忽略迟到的结果', async () => {
  await mountEditor(true);
  let finishTest!: () => void;
  mockTestConnection.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishTest = resolve;
      })
  );
  const buttons = root.root.findAllByType(TouchableOpacity);
  await act(async () => {
    void buttons[buttons.length - 1].props.onPress();
  });
  const signal = mockTestConnection.mock.calls[0][0] as AbortSignal;
  await act(async () => {
    mockFocused = false;
    root.update(<ServerEditorScreen {...root.root.findByType(ServerEditorScreen).props} />);
  });
  await act(async () => {
    finishTest();
  });
  expect(signal.aborted).toBe(true);
  expect(Alert.alert).not.toHaveBeenCalled();
});

it('新建 S3 默认使用桌面前缀，允许清空', async () => {
  await mountEditor(false);
  const buttons = root.root.findAllByType(TouchableOpacity);
  await act(async () => buttons[2].props.onPress());
  const prefix = () => root.root.findAllByType(TextInput).at(-1);
  expect(prefix().props.value).toBe('syncclipboard');
  await act(async () => prefix().props.onChangeText(''));
  expect(prefix().props.value).toBe('');
});

it.each([
  ['s3', undefined],
  ['s3', ''],
  ['s3', 'custom'],
  ['webdav', ''],
  ['webdav', 'custom'],
] as const)('编辑 %s 并选择 S3 时保留原前缀 %s', async (type, objectPrefix) => {
  const original = mockStore.config.servers;
  const server = { ...original[0], type, objectPrefix };
  mockStore.config.servers = [server];
  try {
    await mountEditor(true);
    const buttons = root.root.findAllByType(TouchableOpacity);
    await act(async () => buttons[2].props.onPress());
    expect(root.root.findAllByType(TextInput).at(-1).props.value).toBe(objectPrefix ?? '');
  } finally {
    mockStore.config.servers = original;
  }
});
