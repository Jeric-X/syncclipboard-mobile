import { render, fireEvent } from '@testing-library/react-native';
import { TransferIndicator } from '@/components/TransferIndicator';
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
