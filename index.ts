// 在加载应用模块前记录本次 JS 启动起点，UI 与 Headless 共用，前后台切换不重置。
import './src/services/StartupTiming';

import { registerRootComponent } from 'expo';
import { AppRegistry, Platform } from 'react-native';

import App from './App';
import QuickActionApp from './src/QuickActionApp';
import ServiceRestartApp from './src/ServiceRestartApp';
import SmsUploadTask from './src/tasks/SmsUploadTask';
import ServiceRuntimeHeadlessTask from './src/services/headless/ServiceRuntimeHeadlessTask';
import { installServiceRuntime } from './src/services/ServiceRuntime';
import { getClientService } from './src/services/client/ClientService';
import { waitForHistoryUpload } from './src/services/history/historySyncReadiness';
import { notifyColdStart } from './src/services/ColdStartNotification';

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
getClientService().setHistoryUploadReadiness(waitForHistoryUpload);
registerRootComponent(App);

if (Platform.OS === 'android') {
  // Separate entry point for the transparent QuickActionActivity
  AppRegistry.registerComponent('quickAction', () => QuickActionApp);

  // Fallback UI when the user taps a notification after headless recovery fails
  AppRegistry.registerComponent('serviceRestart', () => ServiceRestartApp);

  // Headless JS task for SMS verification code upload (runs without UI)
  AppRegistry.registerHeadlessTask('SmsUploadTask', () => SmsUploadTask);
  AppRegistry.registerHeadlessTask('ServiceRuntimeHeadlessTask', () => ServiceRuntimeHeadlessTask);
}

installServiceRuntime();
notifyColdStart().catch((error) => console.error('[ColdStartNotification] Failed:', error));
