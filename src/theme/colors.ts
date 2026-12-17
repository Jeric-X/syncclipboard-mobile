/**
 * 主题颜色定义
 * 包含亮色和暗色两种模式的颜色配置
 */

const deepBlueLight = {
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
  recordAction: '#0069C9',
  recordFavorite: '#0069C9',
  recordImageFavorite: '#FFFFFF',
  recordCategoryText: '#0069C9',
  localActionFill: '#155EAD',
  localActionText: '#FFFFFF',
  remoteActionFill: '#E4F0FF',
  remoteActionText: '#155598',
  recordTag: '#0768D6',
  recordTagFill: '#EAF3FF',
  recordHighlight: '#FFE6A4',
  recordText: '#246ECB',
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
  messageSuccess: '#4CAF50',
  messageError: '#F44336',

  // 特殊色
  white: '#FFFFFF',
  transparent: 'transparent',
  imagePlaceholder: '#F0F0F0',
  borderSubtle: 'rgba(0, 0, 0, 0.1)',
  shadow: '#000000',

  // Tab Bar
  tabBarBackground: '#F9F9F9',
  tabBarBorder: '#E5E5EA',
  tabBarActive: '#007AFF',
  tabBarInactive: '#8E8E93',

  // 错误卡片
  errorBackground: '#FEE',
  errorBorder: '#FCC',
  errorTitle: '#D00',
  errorText: '#333',
};

const deepBlueDark = {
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
  recordAction: '#73BEFF',
  recordFavorite: '#73BEFF',
  recordImageFavorite: '#FFFFFF',
  recordCategoryText: '#73BEFF',
  localActionFill: '#1C62A8',
  localActionText: '#FFFFFF',
  remoteActionFill: '#ACD4FF',
  remoteActionText: '#103761',
  recordTag: '#68B0FF',
  recordTagFill: '#172F4A',
  recordHighlight: '#725014',
  recordText: '#7BB5FC',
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
  messageSuccess: '#4CAF50',
  messageError: '#F44336',

  // 特殊色
  white: '#FFFFFF',
  transparent: 'transparent',
  imagePlaceholder: '#2C2C2E',
  borderSubtle: 'rgba(255, 255, 255, 0.1)',
  shadow: '#FFFFFF',

  // Tab Bar
  tabBarBackground: '#1C1C1E',
  tabBarBorder: '#38383A',
  tabBarActive: '#0A84FF',
  tabBarInactive: '#8E8E93',

  // 错误卡片
  errorBackground: '#FEE',
  errorBorder: '#FCC',
  errorTitle: '#D00',
  errorText: '#333',
};

export type ColorScheme = typeof deepBlueLight;

/** 暗蓝沿用新版首页的深色主按钮、浅色次按钮和多色类型图标。 */
export const deepBlue = { light: deepBlueLight, dark: deepBlueDark };

/** 默认蓝色沿用 ios-dev 原有的系统色，首页同步操作使用卡片底色和主色描边。 */
function classicBlue(base: ColorScheme): ColorScheme {
  const { primary } = base;
  return {
    ...base,
    localActionFill: primary,
    remoteActionFill: base.surface,
    remoteActionText: primary,
    recordInk: base.text,
    recordLine: base.divider,
    recordAction: primary,
    recordFavorite: primary,
    recordCategoryText: primary,
    recordText: primary,
    recordLink: primary,
    recordImage: primary,
    recordFile: primary,
  };
}

export const lightColors = classicBlue(deepBlue.light);
export const darkColors = classicBlue(deepBlue.dark);

/** 次要按钮与卡片同色时使用文字色描边，预览与实际按钮共用。 */
export function secondaryButtonStyle(colors: ColorScheme) {
  const backgroundColor = colors.remoteActionFill;
  if (backgroundColor.toUpperCase() === colors.surface.toUpperCase()) {
    return { backgroundColor, borderWidth: 1, borderColor: colors.remoteActionText };
  }
  return { backgroundColor };
}
