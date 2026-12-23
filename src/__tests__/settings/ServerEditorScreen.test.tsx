import {
  act,
  render,
  userEvent,
  fireEvent,
  within,
  type RenderResult,
} from '@testing-library/react-native';
import React from 'react';
import { Alert, Linking, Platform } from 'react-native';
import { NetworkError, TimeoutError } from '@/errors';
import { ServerEditorScreen } from '@/screens/settings/ServerEditorScreen';

let mockFocused = true;
const mockCheckNetworkPath = jest.fn();
jest.mock('native-util', () => ({
  checkNetworkPath: (...args: unknown[]) => mockCheckNetworkPath(...args),
}));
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
const mockCreateClient = jest.fn((_config: unknown) => ({ testConnection: mockTestConnection }));
jest.mock('@/services', () => ({
  createClientFromConfig: (config: unknown) => mockCreateClient(config),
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
let root: RenderResult;

function attemptExit() {
  mockPreventRemove?.({ data: { action } });
  return !!mockPreventRemove;
}

function editor(editing: boolean) {
  const props = {
    navigation,
    route: {
      key: 'editor',
      name: 'ServerEditor',
      params: editing ? { serverId: 'example' } : undefined,
    },
  } as unknown as React.ComponentProps<typeof ServerEditorScreen>;
  return <ServerEditorScreen {...props} />;
}

async function mountEditor(editing: boolean) {
  root = await render(editor(editing));
}

function nameField() {
  return root.getByPlaceholderText('server.namePlaceholder');
}

beforeEach(() => {
  mockFocused = true;
  jest.clearAllMocks();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(async () => {
  await root?.unmount();
  jest.restoreAllMocks();
});

it.each([false, true])(
  '仅在草稿有修改时询问，取消保留草稿，放弃重放返回动作（编辑：%s）',
  async (editing) => {
    await mountEditor(editing);
    const originalName = nameField().props.value;
    expect(attemptExit()).toBe(false);
    await fireEvent.changeText(nameField(), 'Draft');
    expect(attemptExit()).toBe(true);
    const buttons = jest.mocked(Alert.alert).mock.lastCall?.[2];
    expect(buttons?.map((button) => button.text)).toEqual([
      'history.discardChanges',
      'common.save',
      'common.cancel',
    ]);
    buttons?.find((button) => button.style === 'cancel')?.onPress?.();
    expect(navigation.dispatch).not.toHaveBeenCalled();
    expect(nameField().props.value).toBe('Draft');
    await fireEvent.changeText(nameField(), originalName);
    expect(attemptExit()).toBe(false);
    await fireEvent.changeText(nameField(), 'Discard');
    expect(attemptExit()).toBe(true);
    jest
      .mocked(Alert.alert)
      .mock.lastCall?.[2]?.find((button) => button.style === 'destructive')
      ?.onPress?.();
    expect(navigation.dispatch).toHaveBeenCalledWith(action);
    expect(mockService.updateServer).not.toHaveBeenCalled();
  }
);

async function saveOnExit() {
  expect(attemptExit()).toBe(true);
  const buttons = jest.mocked(Alert.alert).mock.lastCall?.[2];
  await act(async () => buttons?.find((button) => button.text === 'common.save')?.onPress?.());
}

it('返回时选择保存写入最新草稿，成功后提示已更新', async () => {
  await mountEditor(true);
  await fireEvent.changeText(nameField(), 'New name');
  await saveOnExit();
  expect(mockService.updateServer).toHaveBeenCalledWith(
    0,
    expect.objectContaining({ name: 'New name' })
  );
  expect(navigation.popTo).toHaveBeenCalledWith('SettingsMain', { serverSaved: 'updated' });
  expect(navigation.dispatch).not.toHaveBeenCalled();
  expect(attemptExit()).toBe(false);
});

it('测试连接和保存时均保留 Basic 凭据的首尾空格', async () => {
  await mountEditor(true);
  const credentials = { username: ' 用户 ', password: ' e\u0301:🔑 ' };
  await fireEvent.changeText(
    within(root.getByText('server.username').parent!).getByDisplayValue(''),
    credentials.username
  );
  await fireEvent.changeText(
    within(root.getByText('server.password').parent!).getByDisplayValue(''),
    credentials.password
  );
  await fireEvent.press(root.getByText('server.testConnection'));
  await saveOnExit();
  expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining(credentials));
  expect(mockService.updateServer).toHaveBeenCalledWith(0, expect.objectContaining(credentials));
});

it('新建服务器返回时选择保存也要校验，校验失败保留草稿', async () => {
  await mountEditor(false);
  await fireEvent.changeText(nameField(), 'Draft');
  await saveOnExit();
  expect(Alert.alert).toHaveBeenLastCalledWith('server.errorTitle', 'server.urlRequired');
  expect(navigation.popTo).not.toHaveBeenCalled();
  expect(navigation.dispatch).not.toHaveBeenCalled();
  expect(nameField().props.value).toBe('Draft');
  expect(attemptExit()).toBe(true);
});

it('保存失败继续保护草稿，成功后直接返回', async () => {
  await mountEditor(true);
  await fireEvent.changeText(nameField(), 'Saved');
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
  await userEvent.press(root.getByText('server.testConnection'));
  const signal = mockTestConnection.mock.calls[0][0] as AbortSignal;
  mockFocused = false;
  await root.rerender(editor(true));
  await act(async () => {
    finishTest();
  });
  expect(signal.aborted).toBe(true);
  expect(Alert.alert).not.toHaveBeenCalled();
});

function networkFailure() {
  return new NetworkError('failed', {
    isAxiosError: true,
    request: { responseType: 'text', responseText: 'System error' },
    config: { url: 'https://bucket.example.test:8443/items?signature=secret' },
  });
}

it('所需的 VPN 未连接时提示连接 VPN，不引导修改 App 权限', async () => {
  await mountEditor(true);
  mockTestConnection.mockRejectedValueOnce(networkFailure());
  mockCheckNetworkPath.mockResolvedValueOnce('vpnInactive');
  await fireEvent.press(root.getByText('server.testConnection'));
  expect(Alert.alert).toHaveBeenCalledWith(
    'server.connectionFailedTitle',
    'System error\n\nserver.networkHint.vpnInactive'
  );
});

it.each(['wifiDenied', 'cellularDenied', 'localNetworkDenied', 'unknown'])(
  'iOS 保留原错误并按当前网络状态提示 %s，可打开设置',
  async (reason) => {
    await mountEditor(true);
    const open = jest.spyOn(Linking, 'openSettings').mockResolvedValue();
    mockTestConnection.mockRejectedValueOnce(networkFailure());
    mockCheckNetworkPath.mockResolvedValueOnce(reason);
    await fireEvent.press(root.getByText('server.testConnection'));
    expect(mockCheckNetworkPath).toHaveBeenCalledWith(null, expect.anything());
    const alert = jest.mocked(Alert.alert).mock.lastCall;
    expect(alert?.[1]).toBe(`System error\n\nserver.networkHint.${reason}`);
    alert?.[2]?.find((button) => button.text === 'common.goToSettings')?.onPress?.();
    expect(open).toHaveBeenCalled();
  }
);

it('仅点检查网络后诊断实际端点，不传路径和凭据，取消后忽略结果', async () => {
  await mountEditor(true);
  let finish!: (value: string) => void;
  mockTestConnection.mockRejectedValueOnce(networkFailure());
  mockCheckNetworkPath.mockResolvedValueOnce(null).mockImplementationOnce(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      })
  );
  await userEvent.press(root.getByText('server.testConnection'));
  expect(mockCheckNetworkPath).toHaveBeenCalledTimes(1);
  await act(async () => {
    jest
      .mocked(Alert.alert)
      .mock.lastCall?.[2]?.find((button) => button.text === 'server.checkNetwork')
      ?.onPress?.();
  });
  expect(mockCheckNetworkPath).toHaveBeenLastCalledWith(
    'https://bucket.example.test:8443',
    expect.anything()
  );
  const signal = mockCheckNetworkPath.mock.lastCall?.[1];
  await fireEvent.press(root.getByText('server.cancelTest'));
  expect(signal.aborted).toBe(true);
  await act(async () => finish('localNetworkDenied'));
  expect(Alert.alert).toHaveBeenCalledTimes(1);
});

it.each([
  ['localNetworkDenied', 'localNetworkDenied'],
  [null, 'unknown'],
])('当前网络可用时，按目标路径结果 %s 追加说明', async (result, hint) => {
  await mountEditor(true);
  const failure = new NetworkError('failed', {
    isAxiosError: true,
    message: 'Network Error',
    config: { baseURL: 'http://example.test/webdav', url: '/' },
  });
  mockTestConnection.mockRejectedValueOnce(failure);
  mockCheckNetworkPath.mockResolvedValueOnce(null).mockResolvedValueOnce(result);
  await userEvent.press(root.getByText('server.testConnection'));
  expect(jest.mocked(Alert.alert).mock.lastCall?.[1]).toBe('Network Error');
  await act(async () => {
    jest
      .mocked(Alert.alert)
      .mock.lastCall?.[2]?.find((button) => button.text === 'server.checkNetwork')
      ?.onPress?.();
  });
  expect(mockCheckNetworkPath).toHaveBeenLastCalledWith('http://example.test', expect.anything());
  expect(jest.mocked(Alert.alert).mock.lastCall?.[1]).toBe(
    `Network Error\n\nserver.networkHint.${hint}`
  );
});

it.each([new TimeoutError('timeout'), new Error('401')])(
  '非网络错误保留原提示 %s',
  async (error) => {
    await mountEditor(true);
    mockTestConnection.mockRejectedValueOnce(error);
    await fireEvent.press(root.getByText('server.testConnection'));
    expect(Alert.alert).toHaveBeenCalledWith('server.connectionFailedTitle', error.message);
    expect(mockCheckNetworkPath).not.toHaveBeenCalled();
  }
);

it('Android 网络错误仍只显示原文', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  await mountEditor(true);
  mockTestConnection.mockRejectedValueOnce(networkFailure());
  await fireEvent.press(root.getByText('server.testConnection'));
  expect(Alert.alert).toHaveBeenCalledWith('server.connectionFailedTitle', 'System error');
  expect(mockCheckNetworkPath).not.toHaveBeenCalled();
});

it('新建 S3 默认使用桌面前缀，允许清空', async () => {
  await mountEditor(false);
  await fireEvent.press(root.getByText('server.typeS3'));
  const prefix = root.getByDisplayValue('syncclipboard');
  await fireEvent.changeText(prefix, '');
  expect(prefix).toHaveDisplayValue('');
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
    await fireEvent.press(root.getByText('server.typeS3'));
    const group = root.getByText('server.objectPrefix').parent!;
    expect(within(group).getByDisplayValue(objectPrefix ?? '')).toBeOnTheScreen();
  } finally {
    mockStore.config.servers = original;
  }
});
