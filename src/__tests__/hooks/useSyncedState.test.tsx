import { act, renderHook } from '@testing-library/react-native';
import { useSyncedState } from '@/hooks/useSyncedState';

it('配置加载和外部修改刷新开关，源值未变时保留本地即时操作', async () => {
  const { result, rerender } = await renderHook((saved: boolean) => useSyncedState(saved), {
    initialProps: false,
  });
  expect(result.current[0]).toBe(false);
  await rerender(true);
  expect(result.current[0]).toBe(true);
  await rerender(false);
  expect(result.current[0]).toBe(false);
  await act(() => result.current[1](true));
  await rerender(false);
  expect(result.current[0]).toBe(true);
});
