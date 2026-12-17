import { lightColors, darkColors, type ColorScheme } from './colors';

/** 内置模板的基色，用于编辑器初始化。 */
export const accentSeeds = {
  blue: '#007AFF',
  teal: '#007870',
  green: '#387332',
  violet: '#7146C9',
  rose: '#B63364',
  amber: '#A94E09',
} as const;
export type PresetAccent = keyof typeof accentSeeds;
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
    (typeof value === 'string' && Object.prototype.hasOwnProperty.call(accentSeeds, value))
  );
}

const editableColors = [
  'localActionFill',
  'localActionText',
  'remoteActionFill',
  'remoteActionText',
  'tabBarActive',
  'recordFavorite',
  'controlAccent',
  'recordTagFill',
  'recordTag',
  'recordLens',
  'recordCategoryText',
  'recordText',
  'recordLink',
  'recordImage',
  'recordFile',
] as const satisfies readonly (keyof ColorScheme)[];
export type AccentRole = (typeof editableColors)[number];
export type AccentMode = 'light' | 'dark';
export type RoleColors = Partial<Record<AccentRole, CustomAccent>>;
export type AccentOverrides = Partial<Record<AccentMode, RoleColors>>;

/** 忽略明暗模式空分组、字段顺序和 HEX 大小写。 */
export function sameOverrides(a: AccentOverrides = {}, b: AccentOverrides = {}) {
  return (['light', 'dark'] as const).every((mode) =>
    editableColors.every(
      (role) => a[mode]?.[role]?.toUpperCase() === b[mode]?.[role]?.toUpperCase()
    )
  );
}

/** 只有分类底色使用带透明度的 RRGGBBAA 格式。 */
export function isRoleColor(role: AccentRole, value: unknown): value is CustomAccent {
  if (typeof value !== 'string') {
    return false;
  }
  return isCustomAccent(value) || (role === 'recordLens' && /^#[0-9a-f]{8}$/i.test(value));
}

export function readOverrides(input: unknown): AccentOverrides {
  const output: AccentOverrides = {};
  if (!input || typeof input !== 'object') {
    return output;
  }
  for (const mode of ['light', 'dark'] as const) {
    const values = (input as Record<string, unknown>)[mode];
    if (!values || typeof values !== 'object') {
      continue;
    }
    const colors: RoleColors = {};
    for (const role of editableColors) {
      const value = (values as Record<string, unknown>)[role];
      if (isRoleColor(role, value)) {
        colors[role] = value;
      }
    }
    if (Object.keys(colors).length) {
      output[mode] = colors;
    }
  }
  return output;
}

/** 兼容旧的纯色值存储，仅恢复已知用途和有效色值。 */
export function readAccentSettings(saved: string | null): {
  accent: Accent;
  savedCustom?: CustomAccent;
  overrides: AccentOverrides;
} {
  const overrides: AccentOverrides = {};
  if (isAccent(saved)) {
    return { accent: saved, overrides };
  }
  if (saved) {
    try {
      const data = JSON.parse(saved);
      const overrides = readOverrides(data?.overrides);
      const accent = data?.accent;
      if (isAccent(accent)) {
        if (isCustomAccent(data.savedCustom)) {
          return { accent, savedCustom: data.savedCustom, overrides };
        }
        // 旧版只改单项配色时仍存着预设名称，按同一基色恢复为自定义。
        if (!isCustomAccent(accent) && Object.keys(overrides).length > 0) {
          return { accent: accentSeeds[accent], overrides };
        }
        return { accent, overrides };
      }
    } catch {
      // 损坏的偏好设置回退到默认配色。
    }
  }
  return { accent: 'blue', overrides: {} };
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

function derivePalette(raw: CustomAccent, dark: boolean, optimize = true): ColorScheme {
  const base = dark ? darkColors : lightColors;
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
    controlAccent: primary,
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
    recordFavorite: action,
    recordImageFavorite: base.white,
    recordCategoryText: action,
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

function fromColor(seed: CustomAccent) {
  return { light: derivePalette(seed, false), dark: derivePalette(seed, true) };
}

/** 原版蓝色直接使用项目已有的两套完整配色。所有预设经相同的模板入口应用。 */
const presetPalettes = {
  blue: { light: lightColors, dark: darkColors },
  teal: fromColor(accentSeeds.teal),
  green: fromColor(accentSeeds.green),
  violet: fromColor(accentSeeds.violet),
  rose: fromColor(accentSeeds.rose),
  amber: fromColor(accentSeeds.amber),
} satisfies Record<PresetAccent, Record<AccentMode, ColorScheme>>;

export function accentPalette(
  accent: Accent,
  mode: AccentMode,
  overrides: RoleColors = {}
): ColorScheme {
  const base = isCustomAccent(accent)
    ? derivePalette(accent, mode === 'dark')
    : presetPalettes[accent][mode];
  const result = { ...base, ...overrides };
  if (overrides.localActionFill && !overrides.localActionText) {
    result.localActionText = foregroundOn(result.localActionFill, base.white, 4);
  }
  if (overrides.remoteActionFill && !overrides.remoteActionText) {
    result.remoteActionText = foregroundOn(result.remoteActionFill, base.remoteActionText);
  }
  if (overrides.recordTagFill && !overrides.recordTag) {
    result.recordTag = foregroundOn(result.recordTagFill, base.recordTag);
  }
  if (overrides.recordFavorite) {
    result.recordImageFavorite = overrides.recordFavorite;
  }
  return result;
}

/** 把旧版关闭优化的配色保存为明确的单项值，新模板不依赖旧开关。 */
export function legacyRawColors(seed: CustomAccent, manual: AccentOverrides): AccentOverrides {
  const output: AccentOverrides = {};
  for (const mode of ['light', 'dark'] as const) {
    const raw = derivePalette(seed, mode === 'dark', false);
    const values: RoleColors = {};
    for (const role of editableColors) {
      const value = raw[role];
      if (isRoleColor(role, value)) {
        values[role] = value;
      }
    }
    output[mode] = { ...values, ...manual[mode] };
  }
  return output;
}
