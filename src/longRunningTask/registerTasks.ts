import { Platform } from 'react-native';
import { longRunningTaskManager } from './LongRunningTaskManager';
import { smsForwardingTask } from './SmsForwardingTask';
import { shizukuRecoveryTask } from './ShizukuRecoveryTask';
import { foregroundServiceTask } from './ForegroundServiceTask';
import { historySyncTask } from './HistorySyncTask';
import { clipboardMonitorTask } from './ClipboardMonitorTask';
import { historyTrackerTask } from './HistoryTrackerTask';
import { clipboardSyncTask } from './ClipboardSyncTask';
import { remoteClipboardMonitorTask } from './RemoteClipboardMonitorTask';
import { networkAutoSwitchTask } from './NetworkAutoSwitchTask';
import { setHistoryServerSelection } from '../services/history/historyServerSelection';
import { networkAutoSwitchService } from '../services/NetworkAutoSwitchService';
import { remoteClipboardMonitor } from '../services/sync/RemoteClipboardMonitor';

if (Platform.OS === 'android' || Platform.OS === 'ios') {
  setHistoryServerSelection(() => networkAutoSwitchService.ensureCurrentServer());
  remoteClipboardMonitor.setServerSelection(networkAutoSwitchService);
  longRunningTaskManager.register(networkAutoSwitchTask, true);
}

if (Platform.OS === 'android') {
  // 网络选择与同步回调先于监听器启动，保证 Headless 冷启动也能收到首次变化。
  longRunningTaskManager.register(clipboardSyncTask);
  longRunningTaskManager.register(smsForwardingTask, true);
  // 历史订阅必须先就绪，才能接住监听器启动时发出的首条内容。
  longRunningTaskManager.register(historyTrackerTask, true);
  longRunningTaskManager.register(historySyncTask, true);
  longRunningTaskManager.register(clipboardMonitorTask, true);
  longRunningTaskManager.register(remoteClipboardMonitorTask, true);
  longRunningTaskManager.register(foregroundServiceTask);
  longRunningTaskManager.register(shizukuRecoveryTask);
} else if (Platform.OS === 'ios') {
  // 退后台时同步服务退订；两个 monitor 根据注册的后台运行条件暂停或恢复监听。
  longRunningTaskManager.register(clipboardSyncTask);
  longRunningTaskManager.register(historySyncTask, true);
  longRunningTaskManager.register(clipboardMonitorTask, true);
  longRunningTaskManager.register(remoteClipboardMonitorTask, true);
}
