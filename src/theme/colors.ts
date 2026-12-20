/**
 * 主题颜色定义
 * 包含亮色和暗色两种模式的颜色配置
 */

const lightBase = {
  // 主色调
  primary: '#007AFF',
  controlAccent: '#007AFF',
  onPrimary: '#FFFFFF',
  primaryLight: '#4DA2FF',
  primaryDark: '#0051D5',

  // 次要色
  secondary: '#5AC8FA',
  secondaryLight: '#8ADDFF',
  secondaryDark: '#00A0E0',

  // 成功/错误/警告
  success: '#34C759',
  error: '#FF3B30',
  warning: '#FF9500',
  info: '#5AC8FA',

  // 背景色
  background: '#F2F2F7',
  surface: '#FFFFFF',
  recordInk: '#17191E',
  recordSecondary: '#626671',
  recordLine: '#E9EBEF',
  recordImageFavorite: '#FFFFFF',
  localActionText: '#FFFFFF',
  recordTag: '#0768D6',
  recordTagFill: '#EAF3FF',
  recordHighlight: '#FFE6A4',
  recordLink: '#7550C8',
  recordImage: '#148177',
  recordFile: '#CC5935',
  recordLens: '#48566317',
  recordGlass: '#F4F6FAF5',
  card: '#FFFFFF',

  // 文本色
  text: '#000000',
  textSecondary: '#3C3C43',
  textTertiary: '#8E8E93',
  textDisabled: '#C7C7CC',

  // 边框
  border: '#C6C6C8',
  borderLight: '#E5E5EA',

  // 分隔线
  divider: '#E5E5EA',

  // 叠加层
  overlay: 'rgba(0, 0, 0, 0.3)',
  backdrop: 'rgba(0, 0, 0, 0.5)',

  // 犹态色
  active: '#007AFF',
  inactive: '#C7C7CC',
  disabled: '#E5E5EA',

  // 消息提示色（Material Design 风格）
  messageInfo: '#007AFF',
  messageSuccess: '#4CAF50',
  messageError: '#F44336',

  // 特殊色
  white: '#FFFFFF',
  transparent: 'transparent',
  imagePlaceholder: '#F0F0F0',
  borderSubtle: 'rgba(0, 0, 0, 0.1)',
  shadow: '#000000',

  // Tab Bar
  tabBarBorder: '#E5E5EA',
  tabBarActive: '#007AFF',
  tabBarInactive: '#8E8E93',

  // 错误卡片
  errorBackground: '#FEE',
  errorBorder: '#FCC',
  errorTitle: '#D00',
  errorText: '#333',
};

const darkBase = {
  // 主色调
  primary: '#0A84FF',
  controlAccent: '#0A84FF',
  onPrimary: '#FFFFFF',
  primaryLight: '#409CFF',
  primaryDark: '#006CE0',

  // 次要色
  secondary: '#64D2FF',
  secondaryLight: '#8ADDFF',
  secondaryDark: '#32BEFF',

  // 成功/错误/警告
  success: '#30D158',
  error: '#FF453A',
  warning: '#FF9F0A',
  info: '#64D2FF',

  // 背景色
  background: '#000000',
  surface: '#1C1C1E',
  recordInk: '#F5F5F7',
  recordSecondary: '#AAAEB8',
  recordLine: '#35353B',
  recordImageFavorite: '#FFFFFF',
  localActionText: '#FFFFFF',
  recordTag: '#68B0FF',
  recordTagFill: '#172F4A',
  recordHighlight: '#725014',
  recordLink: '#B496FF',
  recordImage: '#61D2BF',
  recordFile: '#FF916E',
  recordLens: '#FFFFFF22',
  recordGlass: '#24262EF5',
  card: '#2C2C2E',

  // 文本色
  text: '#FFFFFF',
  textSecondary: '#EBEBF5',
  textTertiary: '#8E8E93',
  textDisabled: '#48484A',

  // 边框
  border: '#38383A',
  borderLight: '#48484A',

  // 分隔线
  divider: '#38383A',

  // 叠加层
  overlay: 'rgba(255, 255, 255, 0.1)',
  backdrop: 'rgba(0, 0, 0, 0.7)',

  // 状态色
  active: '#0A84FF',
  inactive: '#48484A',
  disabled: '#3A3A3C',

  // 消息提示色（Material Design 风格）
  messageInfo: '#007AFF',
  messageSuccess: '#4CAF50',
  messageError: '#F44336',

  // 特殊色
  white: '#FFFFFF',
  transparent: 'transparent',
  imagePlaceholder: '#2C2C2E',
  borderSubtle: 'rgba(255, 255, 255, 0.1)',
  shadow: '#FFFFFF',

  // Tab Bar
  tabBarBorder: '#38383A',
  tabBarActive: '#0A84FF',
  tabBarInactive: '#8E8E93',

  // 错误卡片
  errorBackground: '#FEE',
  errorBorder: '#FCC',
  errorTitle: '#D00',
  errorText: '#333',
};

/** 明暗模式共用的基础样式，主题单独设置操作按钮和记录强调色。 */
export const baseColors = { light: lightBase, dark: darkBase };

/** 按 RGB 通道混色，保留六位格式以便控件追加透明度。 */
export function mix(from: string, to: string, ratio: number) {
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

/** 蓝色模板保留首页现有的浅底按钮，描边按钮独立使用卡片底色。 */
function classicBlue(base: typeof lightBase) {
  const { primary } = base;
  return {
    ...base,
    primaryMuted: mix(base.textSecondary, primary, 0.28),
    localActionFill: primary,
    remoteActionFill: base.recordTagFill,
    remoteActionText: base.recordTag,
    outlineActionFill: base.surface,
    outlineActionText: primary,
    recordInk: base.text,
    recordLine: base.divider,
    homeDivider: base.divider,
    searchDivider: base.border,
    recordAction: primary,
    recordFavorite: primary,
    recordCategoryText: primary,
    recordText: primary,
    recordLink: primary,
    recordImage: primary,
    recordFile: primary,
  };
}

export const lightColors = classicBlue(lightBase);
export const darkColors = classicBlue(darkBase);
export type ColorScheme = typeof lightColors;

/** 描边按钮的边框始终跟随文字颜色。 */
export function outlineButtonStyle(colors: ColorScheme) {
  return {
    backgroundColor: colors.outlineActionFill,
    borderWidth: 1,
    borderColor: colors.outlineActionText,
  };
}
