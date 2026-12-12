/**
 * ServiceRestartApp
 * 恢复失败时由用户点击通知打开的备用入口；正常系统重启由 Headless JS 直接恢复。
 * 短暂显示恢复结果，0.5 秒后自动关闭。
 * 注册为 "serviceRestart"（独立于 "main" 入口）。
 */

import { logErrorDetails } from '@/utils/logErrorDetails';
import React, { useEffect, useState } from 'react';
import { StyleSheet, View, Text, BackHandler, StatusBar, Platform } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { ThemeProvider } from './contexts/ThemeContext';
import { I18nProvider } from './contexts/I18nContext';
import { useSettingsStore } from './stores';
import { initLogger } from './utils/Logger';
import { requestServiceRuntime } from './services/ServiceRuntime';
import { useTranslation } from 'react-i18next';

interface ServiceRestartAppProps {
  systemTheme?: 'light' | 'dark';
}

function ServiceRestartContent({ systemTheme }: ServiceRestartAppProps) {
  const { t } = useTranslation();
  const { loadConfig, isLoaded } = useSettingsStore();
  const [result, setResult] = useState<'restored' | 'failed' | null>(null);
  const isDark = systemTheme === 'dark';

  useEffect(() => {
    initLogger();
  }, []);

  useEffect(() => {
    if (!isLoaded) {
      loadConfig();
    }
  }, [isLoaded, loadConfig]);

  // 启动所有后台服务（和主界面一致）
  useEffect(() => {
    if (!isLoaded || Platform.OS !== 'android') return;

    requestServiceRuntime(true)
      .then(() => setResult('restored'))
      .catch((error) => {
        console.error('[ServiceRestartApp] Runtime initialization failed:', logErrorDetails(error));
        setResult('failed');
      });
  }, [isLoaded]);

  // 短暂展示恢复结果后关闭当前页面。
  useEffect(() => {
    if (result === null) {
      return;
    }
    const timer = setTimeout(() => {
      BackHandler.exitApp();
    }, 500);
    return () => clearTimeout(timer);
  }, [result]);

  if (result === null) {
    return null;
  }

  return (
    <View style={styles.container}>
      <StatusBar backgroundColor="transparent" translucent barStyle="light-content" />
      <View style={[styles.card, isDark ? styles.cardDark : styles.cardLight]}>
        {result === 'restored' && <Text style={styles.icon}>✓</Text>}
        <Text style={[styles.text, isDark ? styles.textDark : styles.textLight]}>
          {t(result === 'restored' ? 'syncStatus.serviceRestored' : 'common.operationFailed')}
        </Text>
      </View>
    </View>
  );
}

export default function ServiceRestartApp({ systemTheme }: ServiceRestartAppProps) {
  return (
    <GestureHandlerRootView style={styles.root}>
      <I18nProvider>
        <ThemeProvider systemColorSchemeOverride={systemTheme}>
          <ServiceRestartContent systemTheme={systemTheme} />
        </ThemeProvider>
      </I18nProvider>
    </GestureHandlerRootView>
  );
}

const COLORS = {
  overlay: 'rgba(0, 0, 0, 0.3)',
  shadow: '#000',
  cardLight: '#ffffff',
  cardDark: '#2c2c2e',
  success: '#34c759',
  textLight: '#1c1c1e',
  textDark: '#f2f2f7',
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  container: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: COLORS.overlay,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 24,
    paddingVertical: 16,
    borderRadius: 16,
    gap: 10,
    elevation: 8,
    shadowColor: COLORS.shadow,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 8,
  },
  cardLight: {
    backgroundColor: COLORS.cardLight,
  },
  cardDark: {
    backgroundColor: COLORS.cardDark,
  },
  icon: {
    fontSize: 22,
    color: COLORS.success,
    fontWeight: 'bold',
  },
  text: {
    fontSize: 16,
    fontWeight: '600',
  },
  textLight: {
    color: COLORS.textLight,
  },
  textDark: {
    color: COLORS.textDark,
  },
});
