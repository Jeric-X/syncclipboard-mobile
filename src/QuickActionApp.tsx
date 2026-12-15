/**
 * QuickActionApp
 * Lightweight RN root component for the transparent QuickActionActivity.
 * Renders only a semi-transparent overlay with the sync progress card.
 * Registered as "quickAction" in the AppRegistry (separate from "main").
 *
 * Supports three modes:
 * 1. Quick tile mode (direction): download/upload from quick settings tile
 * 2. Process text mode (text): upload selected text from Android text selection menu
 * 3. Share mode (shareMode): receive shared content from other apps (Android only)
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { StyleSheet, StatusBar, Platform, BackHandler } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { ThemeProvider } from './contexts/ThemeContext';
import { I18nProvider } from './contexts/I18nContext';
import { QuickTileLoadingScreen } from './screens/QuickTileLoadingScreen';
import { DirectShareReceiveScreen } from './screens/DirectShareReceiveScreen';
import { SyncDirection } from './types/sync';
import { useSettingsStore } from './stores';
import { initLogger } from './utils/Logger';
import { pauseAutoSync } from './services/sync/autoSyncPause';
import { requestServiceRuntime } from './services/ServiceRuntime';

export interface ShareData {
  type: 'text' | 'file' | 'multiple';
  text?: string;
  uri?: string;
  uris?: string[];
  mimeType?: string;
  fileName?: string;
  /** 多文件分享时每个文件的文件名 */
  fileNames?: string[];
}

interface QuickActionAppProps {
  direction?: string;
  text?: string;
  shareMode?: boolean;
  shareData?: ShareData;
  systemTheme?: 'light' | 'dark';
}

export default function QuickActionApp({
  direction,
  text,
  shareMode,
  shareData,
  systemTheme,
}: QuickActionAppProps) {
  const syncDirection = direction === 'upload' ? SyncDirection.Upload : SyncDirection.Download;
  const { loadConfig, isLoaded } = useSettingsStore();
  const [runtimeReady, setRuntimeReady] = useState(Platform.OS !== 'android');

  const startupPause = useRef<(() => void) | undefined>(undefined);
  const isShare = Boolean((shareMode && shareData) || text);
  const taskDirection = isShare ? SyncDirection.Upload : syncDirection;
  useLayoutEffect(() => {
    if (!isLoaded || !runtimeReady) {
      const release = pauseAutoSync(undefined, taskDirection);
      startupPause.current?.();
      startupPause.current = release;
    }
  }, [isLoaded, runtimeReady, taskDirection]);
  useLayoutEffect(() => () => startupPause.current?.(), []);

  // 子组件在布局阶段接管同向传输，之后才能释放启动时的暂停。
  useEffect(() => {
    if (isLoaded && runtimeReady) {
      startupPause.current?.();
      startupPause.current = undefined;
    }
  }, [isLoaded, runtimeReady, taskDirection]);

  useEffect(() => {
    initLogger();
  }, []);

  useEffect(() => {
    if (!isLoaded) {
      loadConfig();
    }
  }, [isLoaded, loadConfig]);

  useEffect(() => {
    if (!isLoaded || Platform.OS !== 'android') {
      return;
    }

    let cancelled = false;
    const ready = () => {
      if (!cancelled) {
        setRuntimeReady(true);
      }
    };
    void requestServiceRuntime('ui').then(ready, ready);

    return () => {
      cancelled = true;
    };
  }, [isLoaded]);

  const handleComplete = useCallback(() => {
    BackHandler.exitApp();
  }, []);

  if (!isLoaded || !runtimeReady) {
    return null;
  }

  let incomingShare = shareMode ? shareData : undefined;
  if (!incomingShare && text) {
    incomingShare = { type: 'text', text };
  }

  if (incomingShare) {
    return (
      <GestureHandlerRootView style={styles.container}>
        <I18nProvider>
          <ThemeProvider systemColorSchemeOverride={systemTheme}>
            <StatusBar barStyle="light-content" />
            <DirectShareReceiveScreen shareData={incomingShare} onComplete={handleComplete} />
          </ThemeProvider>
        </I18nProvider>
      </GestureHandlerRootView>
    );
  }

  // Quick tile mode: download/upload
  return (
    <GestureHandlerRootView style={styles.container}>
      <I18nProvider>
        <ThemeProvider systemColorSchemeOverride={systemTheme}>
          <StatusBar barStyle="light-content" />
          <QuickTileLoadingScreen direction={syncDirection} onLoadingComplete={handleComplete} />
        </ThemeProvider>
      </I18nProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
