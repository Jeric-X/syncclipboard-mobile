import type { ColorScheme } from './colors';

/** 色板种子以白色图标可读为准，深色模式的文字和选中态独立提亮。 */
export const accentSeeds = {
  blue: '#007AFF',
  teal: '#007870',
  green: '#387332',
  violet: '#7146C9',
  rose: '#B63364',
  amber: '#A94E09',
};
export type Accent = keyof typeof accentSeeds;
export const accents = Object.keys(accentSeeds) as Accent[];

export function isAccent(value: string | null): value is Accent {
  return value !== null && Object.prototype.hasOwnProperty.call(accentSeeds, value);
}

/** 按 RGB 通道混色，保留六位格式以便控件追加透明度。 */
function mix(from: string, to: string, ratio: number) {
  let result = '#';
  for (const index of [1, 3, 5]) {
    const a = parseInt(from.slice(index, index + 2), 16);
    const b = parseInt(to.slice(index, index + 2), 16);
    result += Math.round(a + (b - a) * ratio)
      .toString(16)
      .padStart(2, '0');
  }
  return result;
}

export function accentPalette(base: ColorScheme, accent: Accent, dark: boolean): ColorScheme {
  // 默认蓝色沿用原有平台色值。
  if (accent === 'blue') {
    return base;
  }
  const seed = accentSeeds[accent];
  const tint = (ratio: number) => mix(seed, '#FFFFFF', ratio);
  const shade = (ratio: number) => mix(seed, '#000000', ratio);
  const action = dark ? tint(0.57) : shade(0.06);
  const primary = dark ? tint(0.29) : seed;
  const secondary = dark ? tint(0.52) : tint(0.24);
  const related = (color: string) => mix(color, action, 0.28);
  return {
    ...base,
    primary,
    primaryDark: shade(0.2),
    primaryLight: tint(0.52),
    secondary,
    secondaryLight: tint(0.72),
    secondaryDark: seed,
    info: secondary,
    active: action,
    tabBarActive: action,
    recordAction: action,
    localActionFill: shade(0.12),
    remoteActionFill: tint(dark ? 0.72 : 0.89),
    remoteActionText: shade(dark ? 0.49 : 0.29),
    recordTag: dark ? tint(0.66) : shade(0.15),
    recordTagFill: mix(base.surface, seed, dark ? 0.3 : 0.09),
    recordLens: action + (dark ? '29' : '17'),
    recordText: action,
    recordImage: related(base.recordImage),
    recordLink: related(base.recordLink),
    recordFile: related(base.recordFile),
  };
}
