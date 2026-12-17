import type { TFunction } from 'i18next';
import {
  accents,
  isAccent,
  isCustomAccent,
  legacyRawColors,
  readAccentSettings,
  readOverrides,
  type Accent,
  type AccentOverrides,
  type PresetAccent,
} from './accent';

/** 模板只保存基色或内置配色标识和两套单项颜色，不依赖其他用户模板。 */
export type ColorTemplate = {
  id: string;
  name?: string;
  base: Accent;
  overrides: AccentOverrides;
};
export type TemplateLibrary = { selected: string; custom: ColorTemplate[] };
export const builtins: ColorTemplate[] = accents.map((base) => ({ id: base, base, overrides: {} }));
export const defaultLibrary: TemplateLibrary = { selected: 'blue', custom: [] };

export function findTemplate(library: TemplateLibrary, id: string) {
  return library.custom.find((item) => item.id === id) ?? builtins.find((item) => item.id === id);
}

export function isBuiltin(id: string): id is PresetAccent {
  return builtins.some((item) => item.id === id);
}

export function readLibrary(
  saved: string | null,
  legacy: string | null,
  oldOptimization: string | null
): TemplateLibrary {
  if (saved) {
    try {
      const data = JSON.parse(saved);
      if (Array.isArray(data?.custom)) {
        const custom: ColorTemplate[] = [];
        const seen = new Set(builtins.map((item) => item.id));
        for (const item of data.custom) {
          if (
            typeof item?.id !== 'string' ||
            !item.id ||
            seen.has(item.id) ||
            !isAccent(item.base)
          ) {
            continue;
          }
          seen.add(item.id);
          const name = typeof item.name === 'string' ? item.name.trim() : undefined;
          custom.push({
            id: item.id,
            base: item.base,
            name,
            overrides: readOverrides(item.overrides),
          });
        }
        const selected = seen.has(data.selected) ? data.selected : defaultLibrary.selected;
        return { selected, custom };
      }
    } catch {
      // 回退到旧版偏好，保留仍可恢复的配色。
    }
  }
  const { accent, overrides, savedCustom } = readAccentSettings(legacy);
  const base = isCustomAccent(accent) ? accent : savedCustom;
  const custom: ColorTemplate[] = [];
  if (base) {
    custom.push({
      id: 'migrated',
      base,
      overrides: oldOptimization === 'false' ? legacyRawColors(base, overrides) : overrides,
    });
  }
  return { selected: isCustomAccent(accent) ? 'migrated' : accent, custom };
}

export type TemplateAction =
  | { type: 'select' | 'delete'; id: string }
  | { type: 'save'; item: ColorTemplate };

export function updateLibrary(state: TemplateLibrary, action: TemplateAction): TemplateLibrary {
  if (action.type === 'save') {
    const { item } = action;
    if (isBuiltin(item.id) || !item.name?.trim()) {
      return state;
    }
    const custom = state.custom.filter((other) => other.id !== item.id);
    return { selected: item.id, custom: [{ ...item, name: item.name.trim() }, ...custom] };
  }
  if (!findTemplate(state, action.id)) {
    return state;
  }
  if (action.type === 'select') {
    return { ...state, selected: action.id };
  }
  if (isBuiltin(action.id)) {
    return state;
  }
  return {
    selected: state.selected === action.id ? defaultLibrary.selected : state.selected,
    custom: state.custom.filter((other) => other.id !== action.id),
  };
}

export function templateName(item: ColorTemplate, t: TFunction) {
  if (isBuiltin(item.id)) {
    return t(`settings.accentColors.${item.id}`);
  }
  return item.name || t('settings.customColorTheme');
}
