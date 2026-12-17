import { hexToHsv, hsvToHex } from '@/theme/colorPicker';
import { createTheme, darkColors, lightColors } from '@/theme';
import { accents, accentSeeds, isAccent, readAccentSettings } from '@/theme/accent';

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
    remoteActionFill: colors.surface,
    remoteActionText: primary,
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
it.each([
  ['light', '#155EAD', '#E4F0FF', '#155598', '#148177'],
  ['dark', '#1C62A8', '#ACD4FF', '#103761', '#61D2BF'],
] as const)(
  '暗蓝保留 %s 模式的深浅按钮和原有类型配色',
  (mode, fill, remoteFill, remoteText, image) => {
    expect(accents.slice(0, 2)).toEqual(['blue', 'deepBlue']);
    const colors = createTheme('auto', mode, 'deepBlue').colors;
    expect(colors).toMatchObject({
      localActionFill: fill,
      localActionText: '#FFFFFF',
      remoteActionFill: remoteFill,
      remoteActionText: remoteText,
      recordImage: image,
    });
    expect(
      new Set([colors.recordText, colors.recordLink, colors.recordImage, colors.recordFile]).size
    ).toBe(4);
  }
);
it('忽略无效的主题色', () => {
  expect(isAccent(null)).toBe(false);
  expect(isAccent('constructor')).toBe(false);
  expect(isAccent('violet')).toBe(true);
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

it('次要按钮和浅色标签的文字在对比度足够时直接使用基色，不混入黑色', () => {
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
  expect(readAccentSettings('violet')).toEqual({ accent: 'violet', overrides: {} });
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
