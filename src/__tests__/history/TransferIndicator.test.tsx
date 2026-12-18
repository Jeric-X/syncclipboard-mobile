import { render, fireEvent } from '@testing-library/react-native';
import type { TFunction } from 'i18next';
import { HistorySyncStatus } from '@/types/clipboard';
import { recordSummaryLabel, TransferIndicator } from '@/components/TransferIndicator';
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('@/utils', () => ({ formatFileSize: (n: number) => String(n) + ' B' }));
it.each([
  ['upload', 'running', 43, '43%', 'history.cancelUpload'],
  ['download', 'running', -1, '528 B', 'history.cancelDownload'],
  ['download', 'pending', 0, 'transfer.statusPending', 'history.cancelDownload'],
  ['upload', 'waitForRetry', -1, 'transfer.statusWaitForRetry', 'history.cancelUpload'],
] as const)(
  '传输标识 %s %s 进度 %s 显示 %s 并可取消',
  async (type, status, progress, label, cancel) => {
    const stop = jest.fn();
    const screen = await render(
      <TransferIndicator task={{ type, status, progress, bytesTransferred: 528 }} onCancel={stop} />
    );
    expect(screen.getByText(label)).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText(cancel));
    expect(stop).toHaveBeenCalledTimes(1);
  }
);

it.each([
  ['upload', HistorySyncStatus.NeedSync, 'history.uploadingProgress'],
  ['download', HistorySyncStatus.Synced, 'history.downloadingProgress'],
] as const)('摘要只展示当前 %s 进度，不叠加记录同步状态', (type, status, expected) => {
  const translate = ((key: string) => key) as TFunction;
  const task = { type, status: 'running' as const, progress: 42, bytesTransferred: 1024 };
  expect(recordSummaryLabel(translate, status, type === 'download', task)).toBe(expected);
});
