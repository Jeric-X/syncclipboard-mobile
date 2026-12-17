import { createTheme, darkColors, lightColors } from '@/theme';
import { accents, isAccent } from '@/theme/accent';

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
it('已有用户保持默认配色，忽略无效的主题色', () => {
  expect(createTheme('auto', 'light').colors).toBe(lightColors);
  expect(createTheme('dark', 'light').colors).toBe(darkColors);
  expect(isAccent(null)).toBe(false);
  expect(isAccent('constructor')).toBe(false);
  expect(isAccent('violet')).toBe(true);
});
it.each(accents)('主题 %s 在两种模式下都保留本地深底与远程浅底，标签文字可读', (accent) => {
  for (const mode of ['light', 'dark'] as const) {
    const c = createTheme('auto', mode, accent).colors;
    expect(luminance(c.localActionFill)).toBeLessThan(luminance(c.remoteActionFill));
    expect(contrast(c.localActionFill, c.white)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c.remoteActionFill, c.remoteActionText)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c.recordTagFill, c.recordTag)).toBeGreaterThanOrEqual(4.5);
    expect(c.error).toBe(createTheme('auto', mode).colors.error);
    if (accent !== 'blue') {
      expect(c.tabBarActive).toBe(c.recordAction);
      expect(c.recordAction).not.toEqual(createTheme('auto', mode).colors.recordAction);
    }
  }
});
