/**
 * 主题上下文
 * 提供主题切换和访问功能
 */

import React, { createContext, useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useColorScheme } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createTheme, type Theme, type ThemeMode } from '@/theme';
import {
  builtins,
  defaultLibrary,
  findTemplate,
  readLibrary,
  updateLibrary,
  type TemplateAction,
  type TemplateLibrary,
  type ColorTemplate,
} from '@/theme/colorTemplates';
const TEMPLATES_STORAGE_KEY = '@syncclipboard:color_templates';
const ACCENT_STORAGE_KEY = '@syncclipboard:theme_accent';
const THEME_STORAGE_KEY = '@syncclipboard:theme_mode';

interface ThemeContextValue {
  theme: Theme;
  appearanceLoaded: boolean;
  library: TemplateLibrary;
  selectedTemplate: ColorTemplate;
  changeTemplate: (action: TemplateAction) => Promise<boolean>;
  themeMode: ThemeMode;
  setThemeMode: (mode: ThemeMode) => Promise<void>;
  toggleTheme: () => Promise<void>;
}

export const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

interface ThemeProviderProps {
  children: React.ReactNode;
  initialMode?: ThemeMode;
  /** Override system color scheme (e.g. from native Activity's current configuration) */
  systemColorSchemeOverride?: 'light' | 'dark';
}

export const ThemeProvider: React.FC<ThemeProviderProps> = ({
  children,
  initialMode = 'auto',
  systemColorSchemeOverride,
}) => {
  const rnColorScheme = (useColorScheme() ?? 'light') === 'dark' ? 'dark' : 'light';
  const systemColorScheme = systemColorSchemeOverride ?? rnColorScheme;
  const [themeMode, setThemeModeState] = useState<ThemeMode>(initialMode);
  const [appearanceLoaded, setAppearanceLoaded] = useState(false);
  const [library, setLibrary] = useState(defaultLibrary);
  const currentLibrary = useRef(defaultLibrary);
  const modeChanged = useRef(false);
  const selectedTemplate = findTemplate(library, library.selected) ?? builtins[0];
  const theme = useMemo(
    () =>
      createTheme(themeMode, systemColorScheme, selectedTemplate.base, selectedTemplate.overrides),
    [themeMode, systemColorScheme, selectedTemplate]
  );

  // 首次读取期间的手动选择优先于存储中的旧值。
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      AsyncStorage.getItem(THEME_STORAGE_KEY),
      AsyncStorage.getItem(TEMPLATES_STORAGE_KEY),
      AsyncStorage.getItem(ACCENT_STORAGE_KEY),
    ])
      .then(([mode, saved, color]) => {
        if (cancelled) {
          return;
        }
        const validMode = mode === 'light' || mode === 'dark' || mode === 'auto';
        if (!modeChanged.current && validMode) {
          setThemeModeState(mode);
        }
        if (currentLibrary.current === defaultLibrary) {
          currentLibrary.current = readLibrary(saved, color);
          setLibrary(currentLibrary.current);
        }
      })
      .catch((error) => console.error('Failed to load appearance:', error))
      .finally(() => {
        if (!cancelled) {
          setAppearanceLoaded(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const changeTemplate = useCallback(async (action: TemplateAction) => {
    const previous = currentLibrary.current;
    const next = updateLibrary(previous, action);
    currentLibrary.current = next;
    try {
      await AsyncStorage.setItem(TEMPLATES_STORAGE_KEY, JSON.stringify(next));
      if (currentLibrary.current === next) {
        setLibrary(next);
      }
      return true;
    } catch (error) {
      if (currentLibrary.current === next) {
        currentLibrary.current = previous;
      }
      console.error('Failed to save color templates:', error);
      return false;
    }
  }, []);

  const setThemeMode = useCallback(async (mode: ThemeMode) => {
    try {
      modeChanged.current = true;
      setThemeModeState(mode);
      await AsyncStorage.setItem(THEME_STORAGE_KEY, mode);
    } catch (error) {
      console.error('Failed to save theme mode:', error);
    }
  }, []);

  const toggleTheme = useCallback(async () => {
    const newMode: ThemeMode = themeMode === 'light' ? 'dark' : 'light';
    await setThemeMode(newMode);
  }, [themeMode, setThemeMode]);

  const value: ThemeContextValue = {
    theme,
    appearanceLoaded,
    library,
    selectedTemplate,
    changeTemplate,
    themeMode,
    setThemeMode,
    toggleTheme,
  };

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
};
