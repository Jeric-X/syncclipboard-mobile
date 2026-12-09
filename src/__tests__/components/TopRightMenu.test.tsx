import React from 'react';
// @ts-expect-error React Native 的 Jest 依赖未附带 renderer 类型声明。
import TestRenderer, { act } from 'react-test-renderer';
import { AppState, Modal, Platform, TouchableOpacity } from 'react-native';
import { TopRightMenu } from '@/components/TopRightMenu';

jest.mock('react-native-feather', () => ({
  MoreVertical: 'MoreVertical',
  ChevronRight: 'ChevronRight',
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));

const testGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const initialEnvironment = testGlobal.IS_REACT_ACT_ENVIRONMENT;
const initialOS = Platform.OS;
let root: ReturnType<typeof TestRenderer.create>;

function openMenu() {
  const trigger = root.root.findByType(TouchableOpacity);
  trigger.props.ref.current = {
    measure: (callback: (...values: number[]) => void) => callback(0, 0, 48, 40, 342, 49),
  };
  act(() => trigger.props.onPress());
}

beforeEach(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  act(() => root?.unmount());
  jest.restoreAllMocks();
  Platform.OS = initialOS;
  testGlobal.IS_REACT_ACT_ENVIRONMENT = initialEnvironment;
});

it.each(['ios', 'android'] as const)('%s 菜单忽略禁用项，选中的动作只执行一次', (platform) => {
  Platform.OS = platform;
  const action = jest.fn();
  const disabledAction = jest.fn();
  const items = [
    { label: 'Disabled', disabled: true, onPress: disabledAction },
    { label: 'Sort', submenu: [{ label: 'Newest', onPress: action }] },
  ];
  act(() => {
    root = TestRenderer.create(<TopRightMenu items={items} />);
  });

  openMenu();
  const rows = () => root.root.findByType(Modal).findAllByType(TouchableOpacity);
  expect(rows()[0].props.disabled).toBe(true);
  act(() => rows()[0].props.onPress());
  expect(disabledAction).not.toHaveBeenCalled();
  act(() => rows()[1].props.onPress());
  act(() => rows()[0].props.onPress());

  const modal = root.root.findByType(Modal);
  expect(modal.props.visible).toBe(false);
  expect(action).toHaveBeenCalledTimes(platform === 'ios' ? 0 : 1);
  act(() => modal.props.onDismiss());
  act(() => modal.props.onDismiss());
  expect(action).toHaveBeenCalledTimes(1);
});

it.each([
  ['ios', 'inactive'],
  ['ios', 'background'],
  ['android', 'background'],
] as const)('%s 菜单在 %s 时关闭且不执行菜单项', (platform, state) => {
  Platform.OS = platform;
  const listener = jest.spyOn(AppState, 'addEventListener');
  listener.mockClear();
  const action = jest.fn();
  const onClose = jest.fn();
  act(() => {
    root = TestRenderer.create(
      <TopRightMenu items={[{ label: 'Upload', onPress: action }]} onClose={onClose} />
    );
  });
  openMenu();

  act(() => {
    for (const [event, handler] of listener.mock.calls) {
      if (event === 'change') {
        handler(state);
      }
    }
  });
  expect(root.root.findByType(Modal).props.visible).toBe(false);
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(action).not.toHaveBeenCalled();
});
