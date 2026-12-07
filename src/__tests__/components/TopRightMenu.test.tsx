import React from 'react';
// @ts-expect-error React Native 的 Jest 依赖未附带 renderer 类型声明。
import TestRenderer, { act } from 'react-test-renderer';
import { Modal, Platform, TouchableOpacity } from 'react-native';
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

beforeEach(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  act(() => root?.unmount());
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

  const trigger = root.root.findByType(TouchableOpacity);
  trigger.props.ref.current = {
    measure: (callback: (...values: number[]) => void) => callback(0, 0, 48, 40, 342, 49),
  };
  act(() => trigger.props.onPress());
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
