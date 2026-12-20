import { hexToHsv, hsvToHex } from '@/theme/colorPicker';
import { createTheme, darkColors, lightColors } from '@/theme';
import { accents, accentSeeds, isAccent, readAccentSettings, readOverrides } from '@/theme/accent';

function luminance(color: string) {
  const channels = [1, 3, 5].map((offset) => {
    const v = parseInt(color.slice(offset, offset + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}
function contrast(a: string, b: string) {
  const x = luminance(a),
    y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
it.each([
  ['light', '#007AFF', lightColors],
  ['dark', '#0A84FF', darkColors],
] as const)('内置蓝色在 %s 模式沿用 ios-dev 的操作、导航和图标颜色', (mode, primary, palette) => {
  const colors = createTheme('auto', mode, 'blue').colors;
  expect(colors).toEqual(palette);
  expect(colors).toMatchObject({
    primary,
    controlAccent: primary,
    tabBarActive: primary,
    localActionFill: primary,
    localActionText: '#FFFFFF',
    remoteActionFill: colors.recordTagFill,
    remoteActionText: colors.recordTag,
    outlineActionFill: colors.surface,
    outlineActionText: primary,
    recordText: primary,
    recordLink: primary,
    recordFile: primary,
    recordImage: primary,
    recordAction: primary,
  });
  const generated = createTheme('auto', mode, accentSeeds.blue).colors;
  expect(generated.localActionFill).toBe(accentSeeds.blue);
  expect(generated.remoteActionFill).not.toBe(colors.surface);
  expect(generated.recordImage).not.toBe(generated.recordLink);
});
it('复制蓝色模板后修改标签和按钮互不影响，主题色保持只读', () => {
  const overrides = readOverrides({
    light: {
      primary: '#000000',
      primaryMuted: '#000000',
      recordTagFill: '#102030',
      outlineActionText: '#334455',
      remoteActionFill: '#FFFFFF',
    },
  });
  expect(overrides.light).toEqual({
    recordTagFill: '#102030',
    outlineActionText: '#334455',
    remoteActionFill: '#FFFFFF',
  });
  const c = createTheme('light', 'light', 'blue', overrides).colors;
  expect(c.primaryMuted).toBe(lightColors.primaryMuted);
  expect(c.remoteActionFill).toBe('#FFFFFF');
  expect(c.recordTagFill).toBe('#102030');
  expect(c.outlineActionText).toBe('#334455');
  expect(c.localActionFill).toBe(c.primary);
});

it.each(accents)('恢复 %s 模板的分割线时只覆盖指定模式的首页和历史页', (accent) => {
  const overrides = readOverrides({ dark: { recordLine: '#AABBCC' } });
  const light = createTheme('auto', 'light', accent, overrides).colors;
  expect(light.homeDivider).toBe(light.divider);
  expect(light.searchDivider).toBe(light.border);
  expect(light.recordLine).toBe(createTheme('auto', 'light', accent).colors.recordLine);

  const dark = createTheme('auto', 'dark', accent, overrides).colors;
  expect(dark).toEqual({
    ...createTheme('auto', 'dark', accent).colors,
    recordLine: '#AABBCC',
    homeDivider: '#AABBCC',
    searchDivider: '#AABBCC',
  });
});

it('忽略无效的主题色', () => {
  expect(isAccent(null)).toBe(false);
  expect(isAccent('constructor')).toBe(false);
  expect(isAccent('rose')).toBe(true);
});
const custom = [
  '#FFFFFF',
  '#000000',
  '#FFFF00',
  '#00FF00',
  '#0000FF',
  '#cE48Fa',
  '#818181',
  '#A13C09',
  '#00FFEE',
  '#FF0066',
] as const;
it.each(custom)('自定义颜色 %s 可以持久化并在调色盘中无损往返', (hex) => {
  expect(isAccent(hex)).toBe(true);
  expect(hsvToHex(hexToHsv(hex))).toBe(hex.toUpperCase());
});
it.each(['#fff', 'ff88aa', '#12345600', '#12345X', ' #112233', ''])(
  '拒绝非法主题色 %s',
  (value) => {
    expect(isAccent(value)).toBe(false);
  }
);
it('灰阶保留上一次色相，色条两端都是红色', () => {
  expect(hexToHsv('#666666', 0.75).h).toBe(0.75);
  expect(hsvToHex({ h: 1, s: 1, v: 1 })).toBe('#FF0000');
  expect(hsvToHex({ h: 0, s: 1, v: 1 })).toBe('#FF0000');
});
it.each([...accents.filter((accent) => accent !== 'blue'), ...custom])(
  '主题 %s 在两种模式下按按钮和标签背景选择文字颜色',
  (accent) => {
    for (const mode of ['light', 'dark'] as const) {
      const c = createTheme('auto', mode, accent).colors;
      expect(contrast(c.localActionFill, c.localActionText)).toBeGreaterThanOrEqual(4);
      expect(contrast(c.remoteActionFill, c.remoteActionText)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c.recordTagFill, c.recordTag)).toBeGreaterThanOrEqual(4.5);
      expect(c.error).toBe(createTheme('auto', mode).colors.error);
      expect(contrast(c.primary, c.onPrimary)).toBeGreaterThanOrEqual(3);
    }
  }
);

it.each([...custom, ...Object.values(accentSeeds)])(
  '从 %s 派生模板时明暗模式都保留基色',
  (seed) => {
    for (const mode of ['light', 'dark'] as const) {
      const colors = createTheme('auto', mode, seed).colors;
      expect(colors).toMatchObject({
        primary: seed,
        primaryDark: seed,
        localActionFill: seed,
        tabBarActive: seed,
        controlAccent: seed,
        recordFavorite: seed,
        recordAction: seed,
        recordCategoryText: seed,
        recordText: seed,
      });
    }
  }
);

it('浅底按钮和浅色标签的文字在对比度足够时直接使用基色', () => {
  const seed = '#123456';
  const light = createTheme('auto', 'light', seed).colors;
  const dark = createTheme('auto', 'dark', seed).colors;
  expect(light.remoteActionText).toBe(seed);
  expect(dark.remoteActionText).toBe(seed);
  expect(light.recordTag).toBe(seed);
});

it.each([
  ['#007AFF', '#FFFFFF'],
  ['#6BB2FF', '#000000'],
  ['#FFF4A3', '#000000'],
] as const)('单独设置 %s 按钮背景时自动适配文字', (fill, text) => {
  const c = createTheme('auto', 'light', 'blue', { light: { localActionFill: fill } }).colors;
  expect(c.localActionText).toBe(text);
  expect(createTheme('auto', 'dark', fill).colors.localActionText).toBe(text);
  expect(contrast(c.localActionFill, c.localActionText)).toBeGreaterThanOrEqual(4);
});

it('单项颜色独立于主题和明暗模式，未指定文字色时按新的底色重新计算', () => {
  const overrides = {
    light: {
      localActionFill: '#FFFFFF',
      recordFavorite: '#AB0012',
      controlAccent: '#AB1490',
      recordLens: '#12345638',
      recordText: '#5738AA',
    },
  } as const;
  const base = createTheme('auto', 'light').colors;
  const c = createTheme('auto', 'light', 'blue', overrides).colors;
  expect(c.localActionText).toBe('#000000');
  expect(c.recordFavorite).toBe('#AB0012');
  expect(c.controlAccent).toBe('#AB1490');
  expect(c.primary).toBe(base.primary);
  expect(c.recordImageFavorite).toBe('#AB0012');
  expect(c.recordCategoryText).toBe(base.recordCategoryText);
  expect(c.recordLens).toBe('#12345638');
  expect(c.recordText).toBe('#5738AA');
  expect(c.recordFile).toBe(base.recordFile);
  expect(createTheme('auto', 'dark', 'blue', overrides)).toEqual(
    createTheme('auto', 'dark', 'blue')
  );
  const manual = createTheme('light', 'light', 'teal', {
    light: { ...overrides.light, localActionText: '#080820' },
  }).colors;
  expect(manual.localActionText).toBe('#080820');
  expect(manual.recordFavorite).toBe('#AB0012');
});

it('恢复旧版主题色并过滤无效的单项颜色设置', () => {
  expect(readAccentSettings('rose')).toEqual({ accent: 'rose', overrides: {} });
  expect(readAccentSettings('#A45522').accent).toBe('#A45522');
  expect(readAccentSettings('{')).toEqual({ accent: 'blue', overrides: {} });
  const saved = JSON.stringify({
    accent: 'blue',
    overrides: {
      light: {
        controlAccent: '#FFAA8812',
        unknown: '#123456',
        recordText: 'red',
        recordLens: '#FFAA8812',
        recordFile: '#AA1122',
      },
    },
  });
  expect(readAccentSettings(saved).accent).toBe('#007AFF');
  expect(readAccentSettings(saved).overrides).toEqual({
    light: { recordLens: '#FFAA8812', recordFile: '#AA1122' },
  });
});
