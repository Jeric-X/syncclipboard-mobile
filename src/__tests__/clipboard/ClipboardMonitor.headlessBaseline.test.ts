import { AppState } from 'react-native';
import { ClipboardMonitor } from '@/services/clipboard/ClipboardMonitor';
import { LocalClipboard } from '@/services/clipboard/LocalClipboard';

jest.mock('react-native', () => ({
  Platform: { OS: 'android' },
  AppState: { currentState: 'background' },
}));
jest.mock('native-timer', () => ({ setTimer: jest.fn(), clearTimer: jest.fn() }));
jest.mock('@/utils/clipboardProxy', () => ({ isShizukuClipboardRequested: () => false }));
jest.mock('@/services/clipboard/LocalClipboard', () => ({
  LocalClipboard: class {
    registerCopyLifecycleCallbacks() {}
  },
  localClipboard: { registerCopyLifecycleCallbacks: jest.fn() },
}));

it.each([false, true])('首次前台订阅只接收后台基线之后的新复制，重启=%s', async (restart) => {
  AppState.currentState = 'background';
  const clipboard = new LocalClipboard();
  const read = jest.fn(async () => ({ type: 'Text' as const, text: 'old', hasData: false }));
  clipboard.getClipboardContent = read;
  const monitor = new ClipboardMonitor(clipboard);
  const history = jest.fn();
  const sync = jest.fn();
  monitor.addCallback(history);
  try {
    if (restart) {
      monitor.addCallback(sync);
      read.mockResolvedValueOnce({ type: 'Text', text: 'previous session', hasData: false });
      await monitor.start();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(sync).toHaveBeenCalledTimes(1);
      await monitor.stop();
      monitor.removeCallback(sync);
      sync.mockClear();
      history.mockClear();
    }
    await monitor.start();
    await monitor.triggerCheck();
    expect(history).toHaveBeenCalledTimes(1);
    AppState.currentState = 'active';
    monitor.addCallback(sync);
    await monitor.triggerCheck();
    expect(sync).not.toHaveBeenCalled();
    read.mockResolvedValue({ type: 'Text', text: 'new', hasData: false });
    await monitor.triggerCheck();
    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledWith(expect.objectContaining({ text: 'new' }));
  } finally {
    await monitor.stop();
  }
});

it('后台已读回停监期间写入的内容时，首次同步订阅仍接收一次该写入', async () => {
  AppState.currentState = 'background';
  const written = { type: 'Text' as const, text: 'written', hasData: false };
  const clipboard = new LocalClipboard();
  clipboard.getClipboardContent = jest.fn().mockResolvedValue(written);
  const monitor = new ClipboardMonitor(clipboard);
  const sync = jest.fn();
  try {
    await monitor.resumeMonitoring(written);
    await monitor.start();
    await monitor.triggerCheck();
    AppState.currentState = 'active';
    monitor.addCallback(sync);
    await monitor.triggerCheck();
    await monitor.triggerCheck();
    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledWith(written);
    await monitor.stop();
    monitor.removeCallback(sync);
    await monitor.start();
    await monitor.triggerCheck();
    monitor.addCallback(sync);
    await monitor.triggerCheck();
    expect(sync).toHaveBeenCalledTimes(1);
  } finally {
    await monitor.stop();
  }
});

it('完整停止后的前台订阅不补发上一会话退订后的被动读取', async () => {
  AppState.currentState = 'active';
  const clipboard = new LocalClipboard();
  const read = jest.fn(async () => ({ type: 'Text' as const, text: 'A', hasData: false }));
  clipboard.getClipboardContent = read;
  const monitor = new ClipboardMonitor(clipboard);
  const sync = jest.fn();
  monitor.addCallback(sync);
  try {
    await monitor.start();
    await monitor.triggerCheck();
    expect(sync).toHaveBeenCalledTimes(1);
    sync.mockClear();
    monitor.removeCallback(sync);
    read.mockResolvedValue({ type: 'Text', text: 'B', hasData: false });
    await monitor.triggerCheck();
    await monitor.stop();
    monitor.addCallback(sync);
    await monitor.start();
    await monitor.triggerCheck();
    expect(sync).not.toHaveBeenCalled();
  } finally {
    await monitor.stop();
  }
});
