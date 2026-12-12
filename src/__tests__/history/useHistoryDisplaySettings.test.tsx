import React from 'react';
// @ts-expect-error React Native 提供 renderer，但未提供类型声明。
import TestRenderer, { act } from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { STORAGE_KEYS } from '@/types/storage';
import { useHistoryDisplaySettings } from '@/hooks/useHistoryDisplaySettings';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

it.each([
  ['{"showFullImage":true}', true, 3],
  ['{"imageGridColumns":1}', false, 1],
  ['{"imageGridColumns":6}', false, 3],
  ['{"imageGridColumns":5}', false, 5],
  ['broken JSON', false, 3],
  ['', false, 3],
  ['[]', false, 3],
] as const)(
  '从 %s 恢复或重建显示设置，连续修改后保留最后的列数和其他偏好',
  async (stored, showFullImage, columns) => {
    const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previous = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = true;
    let settings!: ReturnType<typeof useHistoryDisplaySettings>;
    function Screen() {
      settings = useHistoryDisplaySettings();
      return null;
    }
    let root: ReturnType<typeof TestRenderer.create>;
    try {
      await AsyncStorage.setItem(STORAGE_KEYS.HISTORY_DISPLAY_SETTINGS, stored);
      await act(async () => {
        root = TestRenderer.create(<Screen />);
      });
      expect(settings.imageGridColumns).toBe(columns);
      await act(async () => {
        await Promise.all([
          settings.setImageGridColumns(2),
          settings.setShowHistoryDebugInfo(true),
          settings.setImageGridColumns(5),
        ]);
      });
      await act(async () => root.unmount());
      await act(async () => {
        root = TestRenderer.create(<Screen />);
      });
      expect(settings).toMatchObject({
        isLoading: false,
        imageGridColumns: 5,
        showFullImage,
        showHistoryDebugInfo: true,
      });
    } finally {
      await act(async () => root?.unmount());
      env.IS_REACT_ACT_ENVIRONMENT = previous;
    }
  }
);
