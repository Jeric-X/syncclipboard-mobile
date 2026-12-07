import { GestureHandlerRootView } from 'react-native-gesture-handler';
import {
  Alert,
  AppState,
  StyleSheet,
  Linking,
  ToastAndroid,
  StatusBar,
  View,
  Platform,
} from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import * as QuickActions from 'expo-quick-actions';
import { FullWindowOverlay } from 'react-native-screens';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { ThemeProvider } from './src/contexts/ThemeContext';
import { I18nProvider } from './src/contexts/I18nContext';
import i18n from '@/i18n';
import { readIosShareData } from './src/utils/iosSharing';
import { DirectShareReceiveScreen } from './src/screens/DirectShareReceiveScreen';
import type { ShareData } from './src/QuickActionApp';
import { AppNavigator } from './src/navigation/AppNavigator';
import { QuickTileLoadingScreen } from './src/screens/QuickTileLoadingScreen';
import { SyncDirection } from './src/types/sync';
import { useSettingsStore } from './src/stores';
import { initLogger } from './src/utils/Logger';
import { useTheme } from './src/hooks/useTheme';
import { setDynamicShortcuts } from 'shortcut';
import { moveTaskToBack, setExcludeFromRecents } from 'native-util';
import { requestServiceRuntime, useForegroundRecovery } from './src/services/ServiceRuntime';
import { configService } from './src/services/ConfigService';
import { networkAutoSwitchService } from './src/services/NetworkAutoSwitchService';

const QUICK_UPLOAD_URL = 'syncclipboard://quick-upload';
const QUICK_DOWNLOAD_URL = 'syncclipboard://quick-download';

function parseQuickTileUrl(url: string | null): {
  isQuickTile: boolean;
  fromForeground: boolean;
  direction: SyncDirection;
} {
  if (!url) return { isQuickTile: false, fromForeground: false, direction: SyncDirection.Download };
  const fromForeground = url.includes('fg=1');
  if (url.startsWith(QUICK_UPLOAD_URL)) {
    return { isQuickTile: true, fromForeground, direction: SyncDirection.Upload };
  }
  if (url.startsWith(QUICK_DOWNLOAD_URL)) {
    return { isQuickTile: true, fromForeground, direction: SyncDirection.Download };
  }
  return { isQuickTile: false, fromForeground: false, direction: SyncDirection.Download };
}

function isShareIntentUrl(url: string | null): boolean {
  if (!url) return false;
  try {
    return new URL(url).hostname === 'expo-sharing';
  } catch {
    return false;
  }
}

async function runOverlayNetworkPreflight(): Promise<void> {
  try {
    await networkAutoSwitchService.ensureCurrentServer();
  } catch (error) {
    console.error('[App] Overlay network auto-switch preflight failed:', error);
  }
}

type AppMode = 'checking' | 'home';

export default function App() {
  const [appMode, setAppMode] = useState<AppMode>('checking');
  // 快速操作覆盖层：始终以 overlay 形式显示，不卸载 AppNavigator/HomeScreen
  const nextShareId = useRef(0);
  const [shareRequest, setShareRequest] = useState<{ data: ShareData; key: number } | null>(null);
  const nextQuickActionId = useRef(0);
  const handledLaunchShortcut = useRef(false);
  const [quickActionOverlay, setQuickActionOverlay] = useState<{
    direction: SyncDirection;
    exitAfterSync: boolean;
    key: number;
  } | null>(null);
  const { config, loadConfig, isLoaded } = useSettingsStore();

  useEffect(() => {
    initLogger();
    setDynamicShortcuts();
  }, []);

  useEffect(() => {
    if (!isLoaded) {
      loadConfig();
    }
  }, [isLoaded, loadConfig]);

  // 应用启动时恢复「最近任务隐藏」设置（仅 Android）
  useEffect(() => {
    if (!isLoaded) return;
    if (Platform.OS === 'android' && config?.hideFromRecents) {
      setExcludeFromRecents(true);
    }
  }, [isLoaded, config?.hideFromRecents]);

  const checkSharedContent = useCallback(async () => {
    if (Platform.OS !== 'ios') return;
    const shareData = readIosShareData();
    if (!shareData) return;

    await runOverlayNetworkPreflight();
    await requestServiceRuntime('ui');
    setShareRequest({ data: shareData, key: ++nextShareId.current });
  }, []);

  const closeSharedContent = useCallback(() => {
    setShareRequest(null);
  }, []);

  const showQuickAction = useCallback(
    (direction: SyncDirection, exitAfterSync: boolean, key: number) => {
      if (key === nextQuickActionId.current) {
        setQuickActionOverlay({ direction, exitAfterSync, key });
      }
    },
    []
  );

  useEffect(() => {
    if (Platform.OS !== 'ios') {
      return;
    }

    const handleShortcut = async ({ id }: QuickActions.Action) => {
      if (id !== QUICK_UPLOAD_URL && id !== QUICK_DOWNLOAD_URL) {
        return;
      }
      const key = ++nextQuickActionId.current;
      setQuickActionOverlay(null);
      try {
        const config = await configService.getConfig();
        if (config.networkAutoSwitch.enabled) {
          // iOS 挂起期间可能错过网络变化。一次性选服不启动常驻监听。
          await NetInfo.refresh();
          if (networkAutoSwitchService.isRunning()) {
            await networkAutoSwitchService.refresh();
          }
          await networkAutoSwitchService.selectServerForCurrentNetworkOnce();
        }
        await requestServiceRuntime('ui');
      } catch (error) {
        if (key === nextQuickActionId.current) {
          Alert.alert(
            i18n.t('quickTile.syncFailed'),
            error instanceof Error ? error.message : String(error)
          );
        }
        return;
      }
      showQuickAction(parseQuickTileUrl(id).direction, false, key);
    };
    const subscription = QuickActions.addListener(handleShortcut);
    if (QuickActions.initial && !handledLaunchShortcut.current) {
      handledLaunchShortcut.current = true;
      void handleShortcut(QuickActions.initial);
    }
    return () => subscription.remove();
  }, [showQuickAction]);

  useEffect(() => {
    if (!isLoaded) return;

    // Cold start: app launched via URL scheme
    // 冷启动时 getInitialURL 可能为空，需要重试一次
    const getInitialUrlWithRetry = async (): Promise<string | null> => {
      let url = await Linking.getInitialURL();
      if (!url) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        url = await Linking.getInitialURL();
      }
      return url;
    };

    const initialKey = nextQuickActionId.current;
    getInitialUrlWithRetry().then(async (url) => {
      if (Platform.OS === 'android' && config?.debugUrlScheme) {
        ToastAndroid.show(`getInitialURL: ${url ?? 'null'}`, ToastAndroid.LONG);
      }
      const { isQuickTile, fromForeground, direction } = parseQuickTileUrl(url);
      await requestServiceRuntime('ui');
      setAppMode('home');
      if (isQuickTile) {
        await runOverlayNetworkPreflight();
        showQuickAction(direction, !fromForeground, initialKey);
      }
    });

    // Hot start: app already running, receives URL deep link event
    const urlSub = Linking.addEventListener('url', ({ url }) => {
      if (Platform.OS === 'android' && config?.debugUrlScheme) {
        ToastAndroid.show(`addEventListener url: ${url ?? 'null'}`, ToastAndroid.LONG);
      }
      if (isShareIntentUrl(url)) {
        void checkSharedContent();
        return;
      }
      const { isQuickTile, fromForeground, direction } = parseQuickTileUrl(url);
      if (isQuickTile) {
        const key = ++nextQuickActionId.current;
        runOverlayNetworkPreflight().then(async () => {
          await requestServiceRuntime('ui');
          showQuickAction(direction, !fromForeground, key);
        });
      }
    });

    // 扩展先写 App Group 再唤起主 App。即使链接早于 RN 监听器，仍可恢复本次分享。
    const resumeSub =
      Platform.OS === 'ios'
        ? AppState.addEventListener('change', (state) => {
            if (state === 'active') void checkSharedContent();
          })
        : undefined;
    if (Platform.OS === 'ios') void checkSharedContent();
    return () => {
      urlSub.remove();
      resumeSub?.remove();
    };
  }, [isLoaded, config?.debugUrlScheme, checkSharedContent, showQuickAction]);

  const closeQuickAction = useCallback(() => {
    setQuickActionOverlay((current) => (current === quickActionOverlay ? null : current));
    if (quickActionOverlay?.exitAfterSync && quickActionOverlay.key === nextQuickActionId.current) {
      moveTaskToBack();
    }
  }, [quickActionOverlay]);

  const QuickActionLayer = Platform.OS === 'ios' ? FullWindowOverlay : Fragment;

  return (
    <GestureHandlerRootView style={styles.container}>
      <ThemeProvider>
        <I18nProvider>
          <ThemedStatusBar />
          <HomeNavigation mode={appMode} />
          {shareRequest && (
            <View style={StyleSheet.absoluteFill}>
              <DirectShareReceiveScreen
                key={shareRequest.key}
                shareData={shareRequest.data}
                onComplete={closeSharedContent}
              />
            </View>
          )}
          {quickActionOverlay && (
            <QuickActionLayer>
              <View style={StyleSheet.absoluteFill}>
                <QuickTileLoadingScreen
                  key={quickActionOverlay.key}
                  direction={quickActionOverlay.direction}
                  onLoadingComplete={closeQuickAction}
                  overlayMode
                />
              </View>
            </QuickActionLayer>
          )}
        </I18nProvider>
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}

function HomeNavigation({ mode }: { mode: AppMode }) {
  const recovering = useForegroundRecovery(Boolean);
  return mode === 'checking' || recovering ? null : <AppNavigator />;
}

function ThemedStatusBar() {
  const { theme } = useTheme();
  return (
    <StatusBar
      barStyle={theme.isDark ? 'light-content' : 'dark-content'}
      backgroundColor={theme.colors.surface}
    />
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
