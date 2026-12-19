import { render, type RenderResult } from '@testing-library/react-native';
import { hostNode, hostNodes } from '../helpers/renderer';
import {
  NavigationCoveredContext,
  NavigationOverlayActiveContext,
} from '@/components/NavigationOverlay';
import { TopRightMenu } from '@/components/TopRightMenu';

let mockFocused = true;
let mockDark = false;
jest.mock('@react-navigation/native', () => ({ useIsFocused: () => mockFocused }));
jest.mock('@react-native-menu/menu', () => ({ MenuView: 'MenuView' }));
jest.mock('react-native-feather', () => ({ MoreHorizontal: 'MoreHorizontal' }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: { colors: {}, isDark: mockDark } }),
}));

let root: RenderResult;
const upload = jest.fn();
const changeSort = jest.fn();

beforeEach(async () => {
  jest.clearAllMocks();
  mockFocused = true;
  mockDark = false;
  root = await render(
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

afterEach(async () => {
  await root.unmount();
  jest.restoreAllMocks();
});

it('原生菜单保留禁用项、危险操作和排序子菜单的选中状态', () => {
  const menu = root.getByLabelText('common.moreOptions');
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
  const menu = root.getByLabelText('common.moreOptions');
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

it('菜单主题随应用内外观设置更新', async () => {
  expect(root.getByLabelText('common.moreOptions').props.themeVariant).toBe('light');
  mockDark = true;
  await root.rerender(<TopRightMenu items={[]} />);
  expect(root.getByLabelText('common.moreOptions').props.themeVariant).toBe('dark');
});

it.each(['页面失焦', '快捷卡片', '导航浮层'])('%s 时移除菜单锚点并忽略旧回调', async (reason) => {
  const menuFor = (blocked: boolean) => (
    <NavigationCoveredContext.Provider value={blocked && reason === '快捷卡片'}>
      <NavigationOverlayActiveContext.Provider value={blocked && reason === '导航浮层'}>
        <TopRightMenu items={[{ id: 'upload', label: '上传', onPress: upload }]} />
      </NavigationOverlayActiveContext.Provider>
    </NavigationCoveredContext.Provider>
  );
  await root.rerender(menuFor(false));
  const menu = root.getByLabelText('common.moreOptions').props;
  menu.onOpenMenu();
  mockFocused = reason !== '页面失焦';
  await root.rerender(menuFor(true));
  // 隐藏的原生菜单仍持有锚点，必须确认实例已卸载。
  expect(hostNodes(root, 'MenuView')).toHaveLength(0);
  menu.onPressAction({ nativeEvent: { event: 'upload' } });
  expect(upload).not.toHaveBeenCalled();
});

it('历史页切换时保留三点图标，返回后可操作新菜单', async () => {
  const dock = () => (
    <TopRightMenu keepIconMounted items={[{ id: 'upload', label: '上传', onPress: upload }]} />
  );
  await root.rerender(dock());
  const icon = hostNode(root, 'MoreHorizontal');
  mockFocused = false;
  await root.rerender(dock());
  expect(hostNode(root, 'MoreHorizontal')).toBe(icon);
  mockFocused = true;
  await root.rerender(dock());
  expect(hostNode(root, 'MoreHorizontal')).toBe(icon);
  const menu = root.getByLabelText('common.moreOptions').props;
  menu.onOpenMenu();
  menu.onPressAction({ nativeEvent: { event: 'upload' } });
  expect(upload).toHaveBeenCalledTimes(1);
});

it('页面仍可交互时保留原生菜单，重新渲染后使用最新回调', async () => {
  const menuFor = (onPress: () => void) => (
    <TopRightMenu items={[{ id: 'upload', label: '上传', onPress }]} />
  );
  await root.rerender(menuFor(upload));
  const menu = root.getByLabelText('common.moreOptions');
  menu.props.onOpenMenu();
  const latest = jest.fn();
  await root.rerender(menuFor(latest));
  expect(root.getByLabelText('common.moreOptions')).toBe(menu);
  menu.props.onPressAction({ nativeEvent: { event: 'upload' } });
  expect(latest).toHaveBeenCalledTimes(1);
  expect(upload).not.toHaveBeenCalled();
});

it('同步开始和结束时保留已打开的菜单，按最新状态处理选择', async () => {
  const sync = jest.fn();
  const visibility = jest.fn();
  const menuFor = (busy: boolean) => (
    <TopRightMenu
      items={[
        { id: 'sync', label: busy ? '同步中' : '重新同步', disabled: busy, onPress: sync },
        { id: 'upload', label: '上传', onPress: upload },
      ]}
      onVisibilityChange={visibility}
    />
  );
  await root.rerender(menuFor(false));
  const menu = root.getByLabelText('common.moreOptions');
  menu.props.onOpenMenu();
  await root.rerender(menuFor(true));
  expect(root.getByLabelText('common.moreOptions')).toBe(menu);
  menu.props.onPressAction({ nativeEvent: { event: 'sync' } });
  expect(sync).not.toHaveBeenCalled();
  menu.props.onCloseMenu();

  visibility.mockClear();
  menu.props.onOpenMenu();
  await root.rerender(menuFor(false));
  expect(root.getByLabelText('common.moreOptions')).toBe(menu);
  expect(visibility.mock.calls).toEqual([[true]]);
  menu.props.onPressAction({ nativeEvent: { event: 'upload' } });
  expect(upload).toHaveBeenCalledTimes(1);
  menu.props.onCloseMenu();
  menu.props.onOpenMenu();
  menu.props.onPressAction({ nativeEvent: { event: 'sync' } });
  expect(sync).toHaveBeenCalledTimes(1);
});
