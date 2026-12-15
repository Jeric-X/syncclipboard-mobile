import { act } from 'react';
import TestRenderer from 'react-test-renderer';
import {
  NavigationCoveredContext,
  NavigationOverlayActiveContext,
} from '@/components/NavigationOverlay';
import { MenuView } from '@react-native-menu/menu';
import { TopRightMenu } from '@/components/TopRightMenu';

let mockFocused = true;
let mockDark = false;
jest.mock('@react-navigation/native', () => ({ useIsFocused: () => mockFocused }));
jest.mock('@react-native-menu/menu', () => ({ MenuView: 'MenuView' }));
jest.mock('react-native-feather', () => ({ MoreVertical: 'MoreVertical' }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: { colors: {}, isDark: mockDark } }),
}));

const testGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const initialEnvironment = testGlobal.IS_REACT_ACT_ENVIRONMENT;
let root: TestRenderer.ReactTestRenderer;
const upload = jest.fn();
const changeSort = jest.fn();

beforeEach(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  jest.clearAllMocks();
  mockFocused = true;
  mockDark = false;
  act(() => {
    root = TestRenderer.create(
      <TopRightMenu
        items={[
          { id: 'upload', label: '上传', onPress: upload },
          { id: 'busy', label: '同步中', disabled: true, onPress: upload },
          {
            id: 'sort',
            label: '排序方式',
            submenu: [
              { id: 'time', label: '创建时间', checked: true },
              { id: 'access', label: '访问时间', checked: false, onPress: changeSort },
            ],
          },
          { id: 'clear', label: '清空', destructive: true },
        ]}
      />
    );
  });
});

afterEach(() => {
  act(() => root.unmount());
  jest.restoreAllMocks();
  testGlobal.IS_REACT_ACT_ENVIRONMENT = initialEnvironment;
});

it('原生菜单保留禁用项、危险操作和排序子菜单的选中状态', () => {
  const menu = root.root.findByType(MenuView);
  expect(menu.props.accessibilityLabel).toBe('common.moreOptions');
  expect(menu.props.actions).toMatchObject([
    { id: 'upload', title: '上传' },
    { attributes: { disabled: true } },
    {
      title: '排序方式',
      subactions: [
        { id: 'time', state: 'on' },
        { id: 'access', state: 'off' },
      ],
    },
    { attributes: { destructive: true } },
  ]);
  expect(menu.props.actions[0]).not.toHaveProperty('state');
});

it('忽略无效选择，每次打开只处理第一个有效操作', () => {
  const menu = root.root.findByType(MenuView);
  const select = (event: string) => menu.props.onPressAction({ nativeEvent: { event } });
  menu.props.onOpenMenu();
  select('busy');
  select('missing');
  select('sort');
  select('access');
  select('upload');
  expect(changeSort).toHaveBeenCalledTimes(1);
  expect(upload).not.toHaveBeenCalled();
  menu.props.onOpenMenu();
  select('upload');
  expect(upload).toHaveBeenCalledTimes(1);
});

it('菜单主题随应用内外观设置更新', () => {
  expect(root.root.findByType(MenuView).props.themeVariant).toBe('light');
  mockDark = true;
  act(() => root.update(<TopRightMenu items={[]} />));
  expect(root.root.findByType(MenuView).props.themeVariant).toBe('dark');
});

it.each(['页面失焦', '快捷卡片', '导航浮层'])('%s 时移除菜单锚点并忽略旧回调', (reason) => {
  const render = (blocked: boolean) => (
    <NavigationCoveredContext.Provider value={blocked && reason === '快捷卡片'}>
      <NavigationOverlayActiveContext.Provider value={blocked && reason === '导航浮层'}>
        <TopRightMenu items={[{ id: 'upload', label: '上传', onPress: upload }]} />
      </NavigationOverlayActiveContext.Provider>
    </NavigationCoveredContext.Provider>
  );
  act(() => root.update(render(false)));
  const menu = root.root.findByType(MenuView).props;
  menu.onOpenMenu();
  mockFocused = reason !== '页面失焦';
  act(() => root.update(render(true)));
  expect(root.root.findAllByType(MenuView)).toHaveLength(0);
  menu.onPressAction({ nativeEvent: { event: 'upload' } });
  expect(upload).not.toHaveBeenCalled();
});

it('页面仍可交互时保留原生菜单，重新渲染后使用最新回调', () => {
  const render = (onPress: () => void) => (
    <TopRightMenu items={[{ id: 'upload', label: '上传', onPress }]} />
  );
  act(() => root.update(render(upload)));
  const menu = root.root.findByType(MenuView);
  menu.props.onOpenMenu();
  const latest = jest.fn();
  act(() => root.update(render(latest)));
  expect(root.root.findByType(MenuView)).toBe(menu);
  menu.props.onPressAction({ nativeEvent: { event: 'upload' } });
  expect(latest).toHaveBeenCalledTimes(1);
  expect(upload).not.toHaveBeenCalled();
});

it('同步状态变化时关闭旧菜单，仅回调变化时保留原生按钮', () => {
  const render = (busy: boolean) => (
    <TopRightMenu
      items={[
        { id: 'sync', label: busy ? '同步中' : '重新同步', disabled: busy, onPress: jest.fn() },
      ]}
    />
  );
  act(() => root.update(render(true)));
  const menu = root.root.findByType(MenuView);
  menu.props.onOpenMenu();
  act(() => root.update(render(true)));
  expect(root.root.findByType(MenuView)).toBe(menu);
  act(() => root.update(render(false)));
  const next = root.root.findByType(MenuView);
  expect(next).not.toBe(menu);
  expect(next.props.actions[0]).toMatchObject({
    title: '重新同步',
    attributes: { disabled: false },
  });
});
