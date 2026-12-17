import { hexToHsv, hsvToHex } from '@/theme/colorPicker';
import { createTheme } from '@/theme';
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
it.each(accents)('预设 %s 和相同的自定义色使用同一套配色规则', (preset) => {
  for (const mode of ['light', 'dark'] as const) {
    for (const optimize of [true, false]) {
      expect(createTheme('auto', mode, preset, optimize)).toEqual(
        createTheme('auto', mode, accentSeeds[preset], optimize)
      );
    }
  }
});

it('默认使用开启优化的蓝色，忽略无效的主题色', () => {
  expect(createTheme('auto', 'light')).toEqual(createTheme('auto', 'light', '#007AFF', true));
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
it.each([...accents, ...custom])(
  '主题 %s 在两种模式下都保留本地深底与远程浅底，标签文字可读',
  (accent) => {
    for (const mode of ['light', 'dark'] as const) {
      const c = createTheme('auto', mode, accent).colors;
      expect(luminance(c.localActionFill)).toBeLessThan(luminance(c.remoteActionFill));
      expect(contrast(c.localActionFill, c.white)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c.remoteActionFill, c.remoteActionText)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c.recordTagFill, c.recordTag)).toBeGreaterThanOrEqual(4.5);
      expect(c.error).toBe(createTheme('auto', mode).colors.error);
      expect(contrast(c.recordAction, c.surface)).toBeGreaterThanOrEqual(4.5);
      expect(c.tabBarActive).toBe(c.recordAction);
      expect(contrast(c.primary, c.onPrimary)).toBeGreaterThanOrEqual(4.5);
    }
  }
);

it.each([...Object.values(accentSeeds), ...custom])('关闭优化后 %s 保留原色并配可读文字', (raw) => {
  for (const mode of ['light', 'dark'] as const) {
    const c = createTheme('auto', mode, raw, false).colors;
    expect(c.primary).toBe(raw);
    expect(c.localActionFill).toBe(raw);
    expect(c.tabBarActive).toBe(raw);
    expect(c.recordAction).toBe(raw);
    expect(contrast(c.primary, c.onPrimary)).toBeGreaterThanOrEqual(4);
    expect(contrast(c.localActionFill, c.localActionText)).toBeGreaterThanOrEqual(4);
    expect(contrast(c.remoteActionFill, c.remoteActionText)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c.recordTagFill, c.recordTag)).toBeGreaterThanOrEqual(4.5);
  }
});

it.each([
  ['blue', '#FFFFFF'],
  ['#007AFF', '#FFFFFF'],
  ['#0078EE', '#FFFFFF'],
  ['#142A40', '#FFFFFF'],
  ['#6BB2FF', '#000000'],
  ['#FFF4A3', '#000000'],
] as const)('关闭优化时根据 %s 的实际底色选用 %s 按钮文字', (accent, text) => {
  for (const mode of ['light', 'dark'] as const) {
    const c = createTheme('auto', mode, accent, false).colors;
    expect(c.localActionText).toBe(text);
    expect(c.onPrimary).toBe(text);
  }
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
  const c = createTheme('auto', 'light', 'blue', true, overrides).colors;
  expect(c.localActionText).toBe('#000000');
  expect(c.recordFavorite).toBe('#AB0012');
  expect(c.controlAccent).toBe('#AB1490');
  expect(c.primary).toBe(base.primary);
  expect(c.recordImageFavorite).toBe('#AB0012');
  expect(c.recordCategoryText).toBe(base.recordCategoryText);
  expect(c.recordLens).toBe('#12345638');
  expect(c.recordText).toBe('#5738AA');
  expect(c.recordFile).toBe(base.recordFile);
  expect(createTheme('auto', 'dark', 'blue', true, overrides)).toEqual(
    createTheme('auto', 'dark', 'blue', true)
  );
  const manual = createTheme('light', 'light', 'teal', false, {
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
