import { GestureHandlerRootView } from 'react-native-gesture-handler';
import {
  AppState,
  StyleSheet,
  Linking,
  ToastAndroid,
  StatusBar,
  View,
  Platform,
} from 'react-native';
import * as QuickActions from 'expo-quick-actions';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ThemeProvider } from './src/contexts/ThemeContext';
import { I18nProvider } from './src/contexts/I18nContext';
import '@/i18n';
import { readIosShareData, type IosShareData } from './src/utils/iosSharing';
import { DirectShareReceiveScreen } from './src/screens/DirectShareReceiveScreen';
import { NavigationOverlayHost } from './src/components/NavigationOverlay';
import { AppNavigator } from './src/navigation/AppNavigator';
import { QuickTileLoadingScreen } from './src/screens/QuickTileLoadingScreen';
import { SyncDirection } from './src/types/sync';
import { useSettingsStore } from './src/stores';
import { initLogger } from './src/utils/Logger';
import { useTheme } from './src/hooks/useTheme';
import { setDynamicShortcuts } from 'shortcut';
import { moveTaskToBack, setExcludeFromRecents } from 'native-util';
import { pauseAutoSync } from '@/services/sync/autoSyncPause';
import { requestServiceRuntime, useForegroundRecovery } from './src/services/ServiceRuntime';

const QUICK_UPLOAD_URL = 'syncclipboard://quick-upload';
const QUICK_DOWNLOAD_URL = 'syncclipboard://quick-download';

function parseQuickTileUrl(url: string | null): {
  isQuickTile: boolean;
  fromForeground: boolean;
  direction: SyncDirection;
} {
  if (!url) return { isQuickTile: false, fromForeground: false, direction: SyncDirection.Download };
  const fromForeground = url.includes('fg=1');
  const matchesAction = (action: string) => {
    if (!url.startsWith(action)) {
      return false;
    }
    // iOS 只允许完整的快捷操作名替换分享卡片。
    return Platform.OS !== 'ios' || /^[/?#]|^$/.test(url.slice(action.length));
  };
  if (matchesAction(QUICK_UPLOAD_URL)) {
    return { isQuickTile: true, fromForeground, direction: SyncDirection.Upload };
  }
  if (matchesAction(QUICK_DOWNLOAD_URL)) {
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

type AppMode = 'checking' | 'home';

type CardRequest =
  | { kind: 'share'; data: IosShareData }
  | { kind: 'shortcut'; direction: SyncDirection }
  | { kind: 'link'; direction: SyncDirection; exitAfterSync: boolean };

type ActiveCard = CardRequest & { key: number; replacement?: AbortController };

export default function App() {
  const [appMode, setAppMode] = useState<AppMode>('checking');
  // 分享和快捷操作共用一个位置。请求序号在等待前台前分配，当前卡片按实例取消和关闭。
  const latestRequest = useRef(0);
  const activeCard = useRef<ActiveCard | null>(null);
  const releaseStartupPause = useRef<(() => void) | undefined>(undefined);
  // 从收到分享起持有附件，包含等待前台、尚未挂载卡片的时间。
  const releaseShare = useRef<(() => void) | undefined>(undefined);
  const [card, setCard] = useState<ActiveCard | null>(null);
  const handledLaunchShortcut = useRef(false);
  const { config, loadConfig, isLoaded } = useSettingsStore();

  useEffect(() => {
    initLogger();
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

  useEffect(
    () => () => {
      latestRequest.current++;
      releaseStartupPause.current?.();
      releaseStartupPause.current = undefined;
      activeCard.current?.replacement?.abort();
      releaseShare.current?.();
      releaseShare.current = undefined;
    },
    []
  );

  // 操作卡片启动任务后自行持有暂停。旧卡片不能释放新请求的启动保护。
  useEffect(() => {
    if (card && card.key === latestRequest.current) {
      releaseStartupPause.current?.();
      releaseStartupPause.current = undefined;
    }
  }, [card]);

  const replaceCard = useCallback((next: ActiveCard | null) => {
    const previous = activeCard.current;
    activeCard.current = next;
    previous?.replacement?.abort();
    setCard(next);
  }, []);

  const showCard = useCallback(
    (request: CardRequest, key: number) => {
      if (key !== latestRequest.current) {
        return;
      }
      const replacement = Platform.OS === 'ios' ? new AbortController() : undefined;
      replaceCard({ ...request, key, replacement });
    },
    [replaceCard]
  );

  const requestCard = useCallback(
    async (request: CardRequest) => {
      const key = ++latestRequest.current;
      // 等待运行时和替换旧卡片期间也不能让反向自动同步抢先写入。
      const direction = request.kind === 'share' ? SyncDirection.Upload : request.direction;
      releaseStartupPause.current ??= pauseAutoSync(undefined, direction);
      // 连续快捷深链沿用原顺序，已启动的操作可在下一条等待前台时先完成。
      const replaceNow = request.kind !== 'link' || activeCard.current?.kind === 'share';
      if (replaceNow) {
        replaceCard(null);
      }
      releaseShare.current?.();
      releaseShare.current = request.kind === 'share' ? request.data.dispose : undefined;
      await requestServiceRuntime('ui');
      showCard(request, key);
    },
    [replaceCard, showCard]
  );

  const checkSharedContent = useCallback(() => {
    if (Platform.OS !== 'ios') {
      return;
    }
    const data = readIosShareData();
    if (data) {
      void requestCard({ kind: 'share', data });
    }
  }, [requestCard]);

  useEffect(() => {
    if (Platform.OS !== 'ios') {
      return;
    }

    const handleShortcut = async ({ id }: QuickActions.Action) => {
      if (id !== QUICK_UPLOAD_URL && id !== QUICK_DOWNLOAD_URL) {
        return;
      }
      await requestCard({ kind: 'shortcut', direction: parseQuickTileUrl(id).direction });
    };
    const subscription = QuickActions.addListener(handleShortcut);
    if (QuickActions.initial && !handledLaunchShortcut.current) {
      handledLaunchShortcut.current = true;
      void handleShortcut(QuickActions.initial);
    }
    return () => subscription.remove();
  }, [requestCard]);

  useEffect(() => {
    if (!isLoaded) return;

    // Cold start: app launched via URL scheme
    // 冷启动时 getInitialURL 可能为空，需要重试一次
    const getInitialUrlWithRetry = async (): Promise<string | null> => {
      try {
        const url = await Linking.getInitialURL();
        if (url) {
          return url;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
        return (await Linking.getInitialURL()) ?? null;
      } catch {
        console.warn('[App] Failed to read the initial URL, continuing normal startup');
        return null;
      }
    };

    // 启动链接早于主屏事件，即使配置加载后才开始读取，也不能覆盖已经收到的请求。
    const initialKey = Platform.OS === 'ios' ? 0 : latestRequest.current;
    getInitialUrlWithRetry().then(async (url) => {
      if (Platform.OS === 'android' && config?.debugUrlScheme) {
        ToastAndroid.show(`getInitialURL: ${url ?? 'null'}`, ToastAndroid.LONG);
      }
      const { isQuickTile, fromForeground, direction } = parseQuickTileUrl(url);
      if (isQuickTile && initialKey === latestRequest.current) {
        releaseStartupPause.current ??= pauseAutoSync(undefined, direction);
      }
      await requestServiceRuntime('ui');
      setAppMode('home');
      if (isQuickTile) {
        showCard({ kind: 'link', direction, exitAfterSync: !fromForeground }, initialKey);
      }
    });

    // Hot start: app already running, receives URL deep link event
    const urlSub = Linking.addEventListener('url', ({ url }) => {
      if (Platform.OS === 'android' && config?.debugUrlScheme) {
        ToastAndroid.show(`addEventListener url: ${url ?? 'null'}`, ToastAndroid.LONG);
      }
      if (isShareIntentUrl(url)) {
        checkSharedContent();
        return;
      }
      const { isQuickTile, fromForeground, direction } = parseQuickTileUrl(url);
      if (isQuickTile) {
        void requestCard({ kind: 'link', direction, exitAfterSync: !fromForeground });
      }
    });

    // 扩展先写 App Group 再唤起主 App。即使链接早于 RN 监听器，仍可恢复本次分享。
    const resumeSub =
      Platform.OS === 'ios'
        ? AppState.addEventListener('change', (state) => {
            if (state === 'active') {
              checkSharedContent();
            }
          })
        : undefined;
    if (Platform.OS === 'ios') {
      checkSharedContent();
    }
    return () => {
      urlSub.remove();
      resumeSub?.remove();
    };
  }, [isLoaded, config?.debugUrlScheme, checkSharedContent, requestCard, showCard]);

  const closeCard = useCallback(() => {
    if (!card || activeCard.current !== card) {
      return;
    }
    activeCard.current = null;
    if (card.kind === 'share') {
      releaseShare.current?.();
      releaseShare.current = undefined;
    }
    setCard(null);
    const shouldExit =
      card.kind === 'link' && card.exitAfterSync && card.key === latestRequest.current;
    if (shouldExit) {
      moveTaskToBack();
    }
  }, [card]);

  return (
    <GestureHandlerRootView style={styles.container}>
      <ThemeProvider>
        <I18nProvider>
          <ThemedStatusBar />
          {Platform.OS === 'android' && <AndroidShortcuts />}
          <HomeNavigation mode={appMode} covered={!!card} />
          {card?.kind === 'share' && (
            <View style={StyleSheet.absoluteFill}>
              <DirectShareReceiveScreen
                key={card.key}
                replacementSignal={card.replacement?.signal}
                shareData={card.data}
                onComplete={closeCard}
              />
            </View>
          )}
          {card && card.kind !== 'share' && (
            <View accessibilityViewIsModal style={StyleSheet.absoluteFill}>
              <QuickTileLoadingScreen
                key={card.key}
                replacementSignal={card.replacement?.signal}
                direction={card.direction}
                onLoadingComplete={closeCard}
              />
            </View>
          )}
        </I18nProvider>
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}

function HomeNavigation({ mode, covered }: { mode: AppMode; covered: boolean }) {
  const recovering = useForegroundRecovery(Boolean);
  return mode === 'checking' || recovering ? null : (
    <NavigationOverlayHost covered={covered}>
      <AppNavigator />
    </NavigationOverlayHost>
  );
}

function AndroidShortcuts() {
  const { appearanceLoaded, theme } = useTheme();
  const { primary, onPrimary } = theme.colors;
  useEffect(() => {
    if (appearanceLoaded) {
      setDynamicShortcuts({ primary, onPrimary }).catch((error) => {
        console.warn('Failed to update Android shortcuts:', error);
      });
    }
  }, [appearanceLoaded, primary, onPrimary]);
  return null;
}

function ThemedStatusBar() {
  const { theme } = useTheme();
  return <StatusBar barStyle={theme.isDark ? 'light-content' : 'dark-content'} />;
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
