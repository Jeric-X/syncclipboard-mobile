/**
 * History Display Settings Hook
 * 历史记录显示设置 - 使用本地 AsyncStorage，避免影响全局状态
 */

import { useState, useCallback, useEffect, useRef } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { STORAGE_KEYS } from '@/types/storage';

export const MIN_GRID_COLUMNS = 1;
export const MAX_GRID_COLUMNS = 5;

function normalizedColumns(columns: number) {
  const valid =
    Number.isInteger(columns) && columns >= MIN_GRID_COLUMNS && columns <= MAX_GRID_COLUMNS;
  return valid ? columns : 3;
}

export type HistoryImageLayout = 'grid' | 'list';

interface HistoryDisplaySettings {
  imageLayout: HistoryImageLayout;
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
  const setImageLayout = useCallback(
    (imageLayout: HistoryImageLayout) => updateSettings({ imageLayout }),
    [updateSettings]
  );
  const setImageGridColumns = useCallback(
    (imageGridColumns: number) =>
      updateSettings({ imageGridColumns: normalizedColumns(imageGridColumns) }),
    [updateSettings]
  );
  const imageLayout: HistoryImageLayout = settings.imageLayout === 'list' ? 'list' : 'grid';
  return {
    imageLayout,
    setImageLayout,
    showFullImage: settings.showFullImage ?? false,
    setShowFullImage,
    showHistoryDebugInfo: settings.showHistoryDebugInfo ?? false,
    setShowHistoryDebugInfo,
    imageGridColumns: normalizedColumns(settings.imageGridColumns ?? 3),
    setImageGridColumns,
    isLoading,
  };
}
