import { act, renderHook } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { builtins, readLibrary, updateLibrary, defaultLibrary } from '@/theme/colorTemplates';
import { createTheme } from '@/theme';
import { useTheme } from '@/hooks/useTheme';

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
}));

it.each(['light', 'dark'] as const)(
  '从 ios-dev 升级且只有明暗设置时继续使用 %s 模式和原版蓝色',
  async (mode) => {
    jest
      .mocked(AsyncStorage.getItem)
      .mockImplementation(async (key) => (key === '@syncclipboard:theme_mode' ? mode : null));
    const view = await renderHook(useTheme, { wrapper: ThemeProvider });
    expect(view.result.current.themeMode).toBe(mode);
    expect(view.result.current.selectedTemplate.id).toBe('blue');
    expect(view.result.current.theme.colors.localActionFill).toBe(
      mode === 'light' ? '#007AFF' : '#0A84FF'
    );
    await view.unmount();
  }
);

it('迁移旧版配色，保存多个模板，重新挂载后可以切换、编辑和删除', async () => {
  const saved = new Map([
    [
      '@syncclipboard:theme_accent',
      JSON.stringify({
        accent: 'teal',
        savedCustom: '#6BB2FF',
        overrides: { light: { recordFavorite: '#AB2255' } },
      }),
    ],
  ]);
  jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => saved.get(key) ?? null);
  jest.mocked(AsyncStorage.setItem).mockImplementation(async (key, value) => {
    saved.set(key, value);
  });
  const mount = () => renderHook(useTheme, { wrapper: ThemeProvider });
  let view = await mount();
  const change = async (action: Parameters<typeof view.result.current.changeTemplate>[0]) =>
    act(async () => {
      await view.result.current.changeTemplate(action);
    });
  expect(view.result.current.selectedTemplate.id).toBe('teal');
  const source = view.result.current.library.custom[0];
  expect(source.base).toBe('#6BB2FF');
  const copy = { ...source, id: 'copy', name: '副本' };
  await change({ type: 'save', item: copy });
  await change({
    type: 'save',
    item: { id: 'plain', name: '独立', base: '#AE3010', overrides: {} },
  });
  await view.unmount();
  view = await mount();
  expect(view.result.current.library.custom).toHaveLength(3);
  expect(view.result.current.selectedTemplate.id).toBe('teal');
  await change({ type: 'save', item: { ...copy, name: '改名', overrides: {} } });
  expect(view.result.current.library.custom).toHaveLength(3);
  expect(view.result.current.selectedTemplate.id).toBe('teal');
  await change({ type: 'select', id: copy.id });
  expect(view.result.current.selectedTemplate.name).toBe('改名');
  await change({ type: 'save', item: { ...copy, name: '当前模板' } });
  expect(view.result.current.selectedTemplate.name).toBe('当前模板');
  expect(view.result.current.theme.colors.recordFavorite).toBe('#AB2255');
  await change({ type: 'select', id: source.id });
  expect(view.result.current.theme.colors.recordFavorite).toBe('#AB2255');
  await change({ type: 'delete', id: copy.id });
  expect(view.result.current.selectedTemplate.id).toBe(source.id);
  await change({ type: 'delete', id: source.id });
  expect(view.result.current.selectedTemplate.id).toBe('blue');
  await view.unmount();
  view = await mount();
  expect(view.result.current.library.custom.map((item) => item.id)).toEqual(['plain']);
  expect(view.result.current.selectedTemplate.id).toBe('blue');
});

it('过滤损坏的模板、重复标识和内置标识，不可覆盖或删除内置模板', () => {
  expect(readLibrary('{', null)).toEqual(defaultLibrary);
  const item = { id: 'blue', name: 'X', base: 'rose', overrides: {} } as const;
  expect(updateLibrary(defaultLibrary, { type: 'delete', id: item.id })).toEqual(defaultLibrary);
  expect(updateLibrary(defaultLibrary, { type: 'save', item })).toEqual(defaultLibrary);
  const custom = [
    item,
    null,
    { ...item, id: 'ok' },
    { ...item, id: 'ok' },
    { id: 'bad', base: 42 },
  ];
  const result = readLibrary(JSON.stringify({ selected: 'bad', custom }), null);
  expect(result.selected).toBe('blue');
  expect(result.custom.map((entry) => entry.id)).toEqual(['ok']);
  const old = readLibrary(null, '#007AFF');
  expect(old.custom[0].base).toBe('#007AFF');
  expect(old.custom[0].overrides).toEqual({});
  expect(old.selected).toBe(old.custom[0].id);
});

it('配置中的主题不存在时，当前模板库和旧版设置都回到蓝色', () => {
  const saved = JSON.stringify({ selected: 'unknown', custom: [] });
  expect(readLibrary(saved, null)).toEqual(defaultLibrary);
  expect(readLibrary(null, 'unknown')).toEqual(defaultLibrary);
  expect(readLibrary(null, JSON.stringify({ accent: 'unknown' }))).toEqual(defaultLibrary);
});

it('自定义模板引用的配色不存在时沿用蓝色，并保留用户的单项修改', () => {
  const overrides = { light: { recordText: '#123456' } };
  const item = { id: 'copy', name: '副本', base: 'unknown', overrides };
  const library = readLibrary(JSON.stringify({ selected: item.id, custom: [item] }), null);
  expect(library.selected).toBe(item.id);
  expect(library.custom).toEqual([{ ...item, base: 'blue' }]);
  expect(readLibrary(JSON.stringify(library), null)).toEqual(library);
});

it.each(builtins)('从内置模板 $id 派生的副本重新加载后两种模式保持一致', (source) => {
  const library = updateLibrary(defaultLibrary, {
    type: 'save',
    item: { ...source, id: 'copy', name: '副本' },
  });
  const restored = readLibrary(JSON.stringify(library), null);
  const copy = restored.custom[0];
  expect(restored.selected).toBe(defaultLibrary.selected);
  for (const mode of ['light', 'dark'] as const) {
    expect(createTheme('auto', mode, copy.base, copy.overrides)).toEqual(
      createTheme('auto', mode, source.base)
    );
  }
});
