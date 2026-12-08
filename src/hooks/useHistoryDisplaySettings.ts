/**
 * History Display Settings Hook
 * 历史记录显示设置 - 使用本地 AsyncStorage，避免影响全局状态
 */

import { useState, useCallback, useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { STORAGE_KEYS } from '@/types/storage';

export const MIN_GRID_COLUMNS = Platform.OS === 'ios' ? 1 : 2;
export const MAX_GRID_COLUMNS = 6;

interface HistoryDisplaySettings {
  showFullImage: boolean;
  showHistoryDebugInfo: boolean;
  imageGridColumns: number;
}

export function useHistoryDisplaySettings() {
  const [settings, setSettings] = useState<Partial<HistoryDisplaySettings>>({});
  const [isLoading, setIsLoading] = useState(true);

  const storageReady = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    async function loadSettings() {
      try {
        const stored = await AsyncStorage.getItem(STORAGE_KEYS.HISTORY_DISPLAY_SETTINGS);
        let parsed;
        try {
          parsed = stored && JSON.parse(stored);
        } catch {
          parsed = null;
        }
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          setSettings((current) => ({ ...parsed, ...current }));
        } else {
          await AsyncStorage.setItem(STORAGE_KEYS.HISTORY_DISPLAY_SETTINGS, '{}');
        }
      } catch (error) {
        console.error('[HistoryDisplaySettings] Failed to load settings:', error);
      } finally {
        setIsLoading(false);
      }
    }
    storageReady.current = loadSettings();
  }, []);

  const updateSettings = useCallback(async (change: Partial<HistoryDisplaySettings>) => {
    setSettings((current) => ({ ...current, ...change }));
    try {
      await storageReady.current;
      await AsyncStorage.mergeItem(STORAGE_KEYS.HISTORY_DISPLAY_SETTINGS, JSON.stringify(change));
    } catch (error) {
      console.error('[HistoryDisplaySettings] Failed to save settings:', error);
    }
  }, []);

  const setShowFullImage = useCallback(
    (showFullImage: boolean) => updateSettings({ showFullImage }),
    [updateSettings]
  );
  const setShowHistoryDebugInfo = useCallback(
    (showHistoryDebugInfo: boolean) => updateSettings({ showHistoryDebugInfo }),
    [updateSettings]
  );
  const setImageGridColumns = useCallback(
    (imageGridColumns: number) => updateSettings({ imageGridColumns }),
    [updateSettings]
  );
  const columns = settings.imageGridColumns ?? 3;
  const validColumns =
    Number.isInteger(columns) && columns >= MIN_GRID_COLUMNS && columns <= MAX_GRID_COLUMNS;

  return {
    showFullImage: settings.showFullImage ?? false,
    setShowFullImage,
    showHistoryDebugInfo: settings.showHistoryDebugInfo ?? false,
    setShowHistoryDebugInfo,
    imageGridColumns: validColumns ? columns : 3,
    setImageGridColumns,
    isLoading,
  };
}
