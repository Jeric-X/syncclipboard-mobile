import type { ColorScheme } from './colors';

/** 预设与自定义颜色均从原始色值生成主题。 */
export const accentSeeds = {
  blue: '#007AFF',
  teal: '#007870',
  green: '#387332',
  violet: '#7146C9',
  rose: '#B63364',
  amber: '#A94E09',
} as const;
type PresetAccent = keyof typeof accentSeeds;
export type CustomAccent = `#${string}`;
export type Accent = PresetAccent | CustomAccent;
export const accents = Object.keys(accentSeeds) as PresetAccent[];

/** 只允许不带透明度的六位色值。 */
export function isCustomAccent(value: string | null): value is CustomAccent {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

export function isAccent(value: string | null): value is Accent {
  return (
    isCustomAccent(value) ||
    (value !== null && Object.prototype.hasOwnProperty.call(accentSeeds, value))
  );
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

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((offset) => {
    const v = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 保留用户原始色值，只调整生成界面配色用的亮度，兼顾浅底文字和深底按钮。 */
function readableSeed(hex: CustomAccent) {
  const brightness = luminance(hex);
  if (brightness >= 0.1 && brightness <= 0.17) {
    return hex;
  }
  const lift = brightness < 0.1;
  const target = lift ? '#FFFFFF' : '#000000';
  for (let step = 1; step <= 32; step++) {
    const candidate = mix(hex, target, step / 32);
    const light = luminance(candidate);
    if (lift ? light >= 0.1 : light <= 0.17) {
      return candidate;
    }
  }
  return hex;
}

/** 优先沿用原前景色，对比不足时改用黑字或白字，保留选定的底色。 */
function foregroundOn(fill: string, preferred: string, minContrast = 4.5) {
  const bg = luminance(fill) + 0.05;
  const fg = luminance(preferred) + 0.05;
  if (Math.max(bg, fg) / Math.min(bg, fg) >= minContrast) {
    return preferred;
  }
  return bg / 0.05 >= 4.5 ? '#000000' : '#FFFFFF';
}

export function accentPalette(
  base: ColorScheme,
  accent: Accent,
  dark: boolean,
  optimize: boolean
): ColorScheme {
  const raw = isCustomAccent(accent) ? accent : accentSeeds[accent];
  const seed = optimize ? readableSeed(raw) : raw;
  const tint = (ratio: number) => mix(seed, '#FFFFFF', ratio);
  const shade = (ratio: number) => mix(seed, '#000000', ratio);
  const action = optimize ? (dark ? tint(0.57) : shade(0.06)) : seed;
  const primary = optimize && dark ? tint(0.29) : seed;
  // 保留原色时，实色按钮在白字对比度达到 4:1 后优先用白字。
  const buttonContrast = optimize ? 4.5 : 4;
  const localActionFill = optimize ? shade(0.12) : seed;
  const remoteActionFill = tint(dark ? 0.72 : 0.89);
  const recordTagFill = mix(base.surface, seed, dark ? 0.3 : 0.09);
  const secondary = dark ? tint(0.52) : tint(0.24);
  const related = (color: string) => mix(color, action, 0.28);
  return {
    ...base,
    primary,
    onPrimary: foregroundOn(primary, base.white, buttonContrast),
    primaryDark: shade(0.2),
    primaryLight: tint(0.52),
    secondary,
    secondaryLight: tint(0.72),
    secondaryDark: seed,
    info: secondary,
    active: action,
    tabBarActive: action,
    recordAction: action,
    localActionFill,
    localActionText: foregroundOn(localActionFill, base.white, buttonContrast),
    remoteActionFill,
    remoteActionText: foregroundOn(remoteActionFill, shade(dark ? 0.49 : 0.29)),
    recordTag: foregroundOn(recordTagFill, dark ? tint(0.66) : shade(0.15)),
    recordTagFill,
    recordLens: action + (dark ? '29' : '17'),
    recordText: action,
    recordImage: related(base.recordImage),
    recordLink: related(base.recordLink),
    recordFile: related(base.recordFile),
  };
}
