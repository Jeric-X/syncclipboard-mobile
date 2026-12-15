import { act, renderHook } from '@testing-library/react-native';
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
    await AsyncStorage.setItem(STORAGE_KEYS.HISTORY_DISPLAY_SETTINGS, stored);
    const { result, unmount } = await renderHook(useHistoryDisplaySettings);
    const settings = result.current;
    expect(settings.imageGridColumns).toBe(columns);
    await act(async () => {
      await Promise.all([
        settings.setImageGridColumns(2),
        settings.setShowHistoryDebugInfo(true),
        settings.setImageGridColumns(5),
      ]);
    });
    await unmount();
    const restored = await renderHook(useHistoryDisplaySettings);
    expect(restored.result.current).toMatchObject({
      isLoading: false,
      imageGridColumns: 5,
      showFullImage,
      showHistoryDebugInfo: true,
    });
  }
);
