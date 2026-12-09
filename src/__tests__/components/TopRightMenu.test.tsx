import React from 'react';
// @ts-expect-error React Native 的 Jest 依赖未附带 renderer 类型声明。
import TestRenderer, { act } from 'react-test-renderer';
import {
  AppState,
  BackHandler,
  I18nManager,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
} from 'react-native';
import { NavigationOverlay, NavigationOverlayHost } from '@/components/NavigationOverlay';
import { TopRightMenu, type MenuItemConfig } from '@/components/TopRightMenu';

const mockNavigation = {
  addListener: jest.fn((_event: 'blur', _listener: () => void) => jest.fn()),
  isFocused: () => true,
};
jest.mock('@react-navigation/native', () => ({ useNavigation: () => mockNavigation }));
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

function openMenu(items: MenuItemConfig[], onClose = jest.fn()) {
  act(() => {
    root = TestRenderer.create(
      <NavigationOverlayHost>
        <TopRightMenu items={items} onClose={onClose} />
      </NavigationOverlayHost>
    );
  });
  const trigger = root.root.findByType(TouchableOpacity);
  act(() => trigger.props.onPress());
  trigger.props.ref.current = {
    getBoundingClientRect: () => ({ left: 82, right: 450, bottom: 100 }),
  };
  const container = () => root.root.findByType(NavigationOverlay).props.children;
  container().props.ref.current = {
    getBoundingClientRect: () => ({ left: 40, right: 470, top: 30 }),
  };
  act(() => container().props.onLayout());
  return container;
}

beforeEach(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  mockNavigation.addListener.mockClear();
});

afterEach(() => {
  act(() => root?.unmount());
  jest.restoreAllMocks();
  Platform.OS = initialOS;
  testGlobal.IS_REACT_ACT_ENVIRONMENT = initialEnvironment;
});

it.each(['ios', 'android'] as const)(
  '%s 主菜单和子菜单共用锚点，连续选择只执行第一次',
  (platform) => {
    Platform.OS = platform;
    const action = jest.fn(() => {
      if (platform === 'ios') {
        expect(root.root.findAllByType(ScrollView)).toHaveLength(0);
      }
    });
    const otherAction = jest.fn();
    const onClose = jest.fn();
    const container = openMenu(
      [
        { label: 'Disabled', disabled: true, onPress: otherAction },
        {
          label: 'Sort',
          submenu: [
            { label: 'Newest', onPress: action },
            { label: 'Oldest', onPress: otherAction },
          ],
        },
      ],
      onClose
    );
    expect(root.root.findAllByType(Modal)).toHaveLength(0);
    expect(StyleSheet.flatten(container().props.style)).toMatchObject({
      paddingTop: 74,
      paddingEnd: 32,
    });
    const rows = () => root.root.findByType(ScrollView).findAllByType(TouchableOpacity);
    expect(rows()[0].props.disabled).toBe(true);
    act(() => rows()[0].props.onPress());
    act(() => rows()[1].props.onPress());
    expect(StyleSheet.flatten(container().props.style)).toMatchObject({
      paddingTop: 74,
      paddingEnd: 32,
    });
    const [first, second] = rows();
    act(() => {
      first.props.onPress();
      second.props.onPress();
      expect(action).toHaveBeenCalledTimes(platform === 'ios' ? 0 : 1);
    });
    expect(root.root.findAllByType(ScrollView)).toHaveLength(0);
    expect(action).toHaveBeenCalledTimes(1);
    expect(otherAction).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  }
);

it.each([
  ['ios', 'inactive'],
  ['ios', 'background'],
  ['android', 'background'],
  ['android', 'blur'],
] as const)('%s 菜单在 %s 时关闭且不执行菜单项', (platform, state) => {
  Platform.OS = platform;
  const listener = jest.spyOn(AppState, 'addEventListener');
  const action = jest.fn();
  const onClose = jest.fn();
  openMenu([{ label: 'Upload', onPress: action }], onClose);
  act(() => {
    for (const [event, handler] of listener.mock.calls) {
      if (state === 'blur') {
        if (event === 'blur') {
          handler('active');
        }
      } else if (event === 'change') {
        handler(state);
      }
    }
  });
  expect(root.root.findAllByType(ScrollView)).toHaveLength(0);
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(action).not.toHaveBeenCalled();
});

it.each(['点空白', '页面失焦', 'Android 返回'])('%s 关闭子菜单且不触发动作', (reason) => {
  Platform.OS = 'android';
  const back = jest.spyOn(BackHandler, 'addEventListener');
  const action = jest.fn();
  openMenu([{ label: 'Sort', submenu: [{ label: 'Newest', onPress: action }] }]);
  act(() => root.root.findByType(ScrollView).findByType(TouchableOpacity).props.onPress());
  act(() => {
    if (reason === '点空白') {
      root.root.findByProps({ accessibilityLabel: 'common.close' }).props.onPress();
    } else if (reason === '页面失焦') {
      mockNavigation.addListener.mock.calls[0][1]();
    } else {
      expect(back.mock.calls[0][1]()).toBe(true);
    }
  });
  expect(root.root.findAllByType(ScrollView)).toHaveLength(0);
  expect(action).not.toHaveBeenCalled();
});

it('快捷卡片覆盖菜单时，宿主交出触摸、读屏焦点和 Android 返回键', () => {
  Platform.OS = 'android';
  const removeBack = jest.fn();
  jest.spyOn(BackHandler, 'addEventListener').mockReturnValue({ remove: removeBack });
  const items = [{ label: 'Upload', onPress: jest.fn() }];
  openMenu(items);
  act(() =>
    root.update(
      <NavigationOverlayHost covered>
        <TopRightMenu items={items} />
      </NavigationOverlayHost>
    )
  );
  const layer = root.root.findByProps({ accessibilityViewIsModal: false });
  expect(layer.props.pointerEvents).toBe('none');
  expect(layer.props.accessibilityElementsHidden).toBe(true);
  expect(removeBack).toHaveBeenCalled();
  expect(items[0].onPress).not.toHaveBeenCalled();
});

it('RTL 布局按按钮和宿主的左边缘对齐菜单', () => {
  jest.replaceProperty(I18nManager, 'isRTL', true);
  const container = openMenu([]);
  expect(StyleSheet.flatten(container().props.style)).toMatchObject({ paddingEnd: 54 });
});
