/**
 * 主题上下文
 * 提供主题切换和访问功能
 */

import React, { createContext, useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useColorScheme } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createTheme, type Theme, type ThemeMode } from '@/theme';
import {
  isCustomAccent,
  readAccentSettings,
  type Accent,
  type AccentOverrides,
  type CustomAccent,
} from '@/theme/accent';

const ACCENT_STORAGE_KEY = '@syncclipboard:theme_accent';
const AUTO_OPTIMIZE_ACCENT_KEY = '@syncclipboard:auto_optimize_accent';
const THEME_STORAGE_KEY = '@syncclipboard:theme_mode';

interface ThemeContextValue {
  theme: Theme;
  accent: Accent;
  customAccent?: CustomAccent;
  accentOverrides: AccentOverrides;
  setAccent: (accent: Accent, overrides?: AccentOverrides) => Promise<void>;
  autoOptimizeAccent: boolean;
  setAutoOptimizeAccent: (enabled: boolean) => Promise<void>;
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
  const [{ accent, savedCustom, overrides: accentOverrides }, setAccentState] = useState(() =>
    readAccentSettings(null)
  );
  const customAccent = isCustomAccent(accent) ? accent : savedCustom;
  const [autoOptimizeAccent, setAutoOptimizeAccentState] = useState(true);
  const optimizationChanged = useRef(false);
  const modeChanged = useRef(false);
  const accentChanged = useRef(false);
  const theme = useMemo(
    () =>
      createTheme(
        themeMode,
        systemColorScheme,
        accent,
        autoOptimizeAccent,
        isCustomAccent(accent) ? accentOverrides : undefined
      ),
    [themeMode, systemColorScheme, accent, autoOptimizeAccent, accentOverrides]
  );

  // 首次读取期间的手动选择优先于存储中的旧值。
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      AsyncStorage.getItem(THEME_STORAGE_KEY),
      AsyncStorage.getItem(ACCENT_STORAGE_KEY),
      AsyncStorage.getItem(AUTO_OPTIMIZE_ACCENT_KEY),
    ])
      .then(([mode, color, optimize]) => {
        if (cancelled) {
          return;
        }
        const validMode = mode === 'light' || mode === 'dark' || mode === 'auto';
        if (!modeChanged.current && validMode) {
          setThemeModeState(mode);
        }
        if (!accentChanged.current) {
          setAccentState(readAccentSettings(color));
        }
        if (!optimizationChanged.current && optimize === 'false') {
          setAutoOptimizeAccentState(false);
        }
      })
      .catch((error) => console.error('Failed to load appearance:', error));
    return () => {
      cancelled = true;
    };
  }, []);

  const setAccent = useCallback(
    async (color: Accent, overrides = accentOverrides) => {
      accentChanged.current = true;
      const settings = {
        accent: color,
        overrides,
        savedCustom: isCustomAccent(color) ? undefined : customAccent,
      };
      setAccentState(settings);
      try {
        await AsyncStorage.setItem(ACCENT_STORAGE_KEY, JSON.stringify(settings));
      } catch (error) {
        console.error('Failed to save accent:', error);
      }
    },
    [accentOverrides, customAccent]
  );

  const setAutoOptimizeAccent = useCallback(async (enabled: boolean) => {
    optimizationChanged.current = true;
    setAutoOptimizeAccentState(enabled);
    try {
      await AsyncStorage.setItem(AUTO_OPTIMIZE_ACCENT_KEY, String(enabled));
    } catch (error) {
      console.error('Failed to save accent optimization:', error);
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
    accent,
    customAccent,
    accentOverrides,
    setAccent,
    autoOptimizeAccent,
    setAutoOptimizeAccent,
    themeMode,
    setThemeMode,
    toggleTheme,
  };

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
};
