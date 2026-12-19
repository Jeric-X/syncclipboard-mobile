import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  AppState,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { localClipboard } from '@/services/clipboard/LocalClipboard';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Copy } from 'react-native-feather';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/hooks/useTheme';
import { currentNetworkService, type WifiPermissionState } from '@/services/CurrentNetworkService';
import {
  isWifiPermissionReadOnly,
  needsWifiAppSettings,
  wifiPermissionHint,
} from './wifiPermission';
import type { MobileNetworkSnapshot } from '@/types/networkAutoSwitch';

export const CurrentNetworkScreen = () => {
  const { theme } = useTheme();
  const { t } = useTranslation();
  const [snapshot, setSnapshot] = useState<MobileNetworkSnapshot | null>(null);
  const [permission, setPermission] = useState<WifiPermissionState>('unavailable');
  const [locationServicesEnabled, setLocationServicesEnabled] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadSnapshot = useCallback(async (refresh = false) => {
    setError(null);
    try {
      const [nextSnapshot, nextPermission] = await Promise.all([
        currentNetworkService.getSnapshot(refresh),
        currentNetworkService.getWifiPermissionState(),
      ]);
      setSnapshot(nextSnapshot);
      setPermission(nextPermission);
      setLocationServicesEnabled(currentNetworkService.isLocationServicesEnabled());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, []);

  useEffect(() => {
    const refresh = () => void loadSnapshot(true);
    refresh();
    const unsubscribe = currentNetworkService.subscribe(loadSnapshot);
    if (Platform.OS !== 'ios') {
      return unsubscribe;
    }
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        refresh();
      }
    });
    return () => {
      subscription.remove();
      unsubscribe();
    };
  }, [loadSnapshot]);

  const applyPermission = async () => {
    try {
      await currentNetworkService.requestWifiPermission();
      await loadSnapshot(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const requestPermission = () => {
    if (Platform.OS === 'ios') {
      return applyPermission();
    }
    Alert.alert(
      t('networkAutoSwitch.wifiPermissionTitle'),
      t('networkAutoSwitch.wifiPermissionMessage'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('common.confirm'),
          onPress: applyPermission,
        },
      ]
    );
  };

  const copyValue = async (value: string) => {
    await localClipboard.copyText(value);
    Alert.alert(t('networkAutoSwitch.copied'));
  };

  const networkTypeLabel = (type: MobileNetworkSnapshot['type']) => {
    const labels = {
      wifi: t('networkAutoSwitch.typeWifi'),
      cellular: t('networkAutoSwitch.typeCellular'),
      ethernet: t('networkAutoSwitch.typeEthernet'),
      vpn: t('networkAutoSwitch.typeVpn'),
      other: t('networkAutoSwitch.typeOther'),
      none: t('networkAutoSwitch.unknown'),
      unknown: t('networkAutoSwitch.unknown'),
    };
    return labels[type];
  };

  const Row = ({ label, value, copy }: { label: string; value: string; copy?: boolean }) => (
    <View style={[styles.row, { borderBottomColor: theme.colors.divider }]}>
      <Text style={[styles.label, { color: theme.colors.textSecondary }]}>{label}</Text>
      <View style={styles.valueArea}>
        <Text selectable style={[styles.value, { color: theme.colors.text }]}>
          {value}
        </Text>
        {copy && (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={`${t('networkAutoSwitch.copied')} ${value}`}
            onPress={() => copyValue(value)}
          >
            <Copy color={theme.colors.primary} width={18} height={18} />
          </TouchableOpacity>
        )}
      </View>
    </View>
  );

  const openAppSettings = needsWifiAppSettings(permission);
  const canRequest = !isWifiPermissionReadOnly(permission);
  const showPermissionButton = canRequest && (permission !== 'granted' || !locationServicesEnabled);

  const ssidValue = () => {
    const hint = wifiPermissionHint(permission);
    if (hint) {
      return t(hint);
    }
    if (permission !== 'granted') return t('networkAutoSwitch.ssidPermissionRequired');
    if (!locationServicesEnabled) return t('networkAutoSwitch.locationServicesRequired');
    return snapshot?.ssid || t('networkAutoSwitch.ssidUnavailable');
  };

  return (
    <SafeAreaView
      style={[styles.container, { backgroundColor: theme.colors.background }]}
      edges={[]}
    >
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content}>
        {error && (
          <Text style={[styles.error, { color: theme.colors.error }]}>
            {t('networkAutoSwitch.loadingFailed', { message: error })}
          </Text>
        )}

        {snapshot && (
          <View
            testID="current-network-card"
            style={[
              styles.card,
              { backgroundColor: theme.colors.surface, borderColor: theme.colors.divider },
            ]}
          >
            <Row
              label={t('networkAutoSwitch.connection')}
              value={
                snapshot.isConnected
                  ? `${t('networkAutoSwitch.connected')} · ${networkTypeLabel(snapshot.type)}`
                  : t('networkAutoSwitch.disconnected')
              }
            />
            <Row
              label={t('networkAutoSwitch.internet')}
              value={
                snapshot.isInternetReachable === null
                  ? t('networkAutoSwitch.unknown')
                  : snapshot.isInternetReachable
                    ? t('networkAutoSwitch.reachable')
                    : t('networkAutoSwitch.unreachable')
              }
            />
            {snapshot.type === 'wifi' && (
              <Row
                label={t('networkAutoSwitch.ssid')}
                value={ssidValue()}
                copy={!!snapshot.ssid && permission === 'granted' && locationServicesEnabled}
              />
            )}
            <View style={[styles.row, { borderBottomColor: theme.colors.divider }]}>
              <Text style={[styles.label, { color: theme.colors.textSecondary }]}>
                {t('networkAutoSwitch.ipAddresses')}
              </Text>
              <View style={styles.ipList}>
                {snapshot.ipAddresses.length > 0 ? (
                  snapshot.ipAddresses.map((address) => (
                    <TouchableOpacity
                      key={address}
                      style={styles.ipRow}
                      accessibilityRole="button"
                      accessibilityLabel={address}
                      onPress={() => copyValue(address)}
                    >
                      <Text selectable style={[styles.value, { color: theme.colors.text }]}>
                        {address}
                      </Text>
                      <Copy color={theme.colors.primary} width={16} height={16} />
                    </TouchableOpacity>
                  ))
                ) : (
                  <Text style={[styles.value, { color: theme.colors.textTertiary }]}>
                    {t('networkAutoSwitch.ipUnavailable')}
                  </Text>
                )}
              </View>
            </View>
            <Row
              label={t('networkAutoSwitch.capturedAt')}
              value={new Date(snapshot.capturedAt).toLocaleTimeString()}
            />
          </View>
        )}

        {showPermissionButton && (
          <TouchableOpacity
            testID="wifi-permission-button"
            style={[styles.primaryButton, { backgroundColor: theme.colors.primary }]}
            onPress={
              !locationServicesEnabled
                ? currentNetworkService.openLocationSettings
                : openAppSettings
                  ? currentNetworkService.openSystemSettings
                  : requestPermission
            }
          >
            <Text style={[styles.primaryButtonText, { color: theme.colors.onPrimary }]}>
              {!locationServicesEnabled
                ? t('networkAutoSwitch.openLocationSettings')
                : openAppSettings
                  ? t('networkAutoSwitch.openSettings')
                  : t('networkAutoSwitch.useCurrentWifi')}
            </Text>
          </TouchableOpacity>
        )}
      </ScrollView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 16, paddingBottom: 36 },
  card: { borderRadius: 12, borderWidth: 1, overflow: 'hidden' },
  row: {
    minHeight: 56,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  label: { fontSize: 14, flexShrink: 0 },
  valueArea: { flex: 1, flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  value: { fontSize: 14, textAlign: 'right' },
  ipList: { flex: 1, gap: 8 },
  ipRow: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 8 },
  primaryButton: { marginTop: 16, minHeight: 48, borderRadius: 10, justifyContent: 'center' },
  primaryButtonText: { fontSize: 16, fontWeight: '600', textAlign: 'center' },
  error: { fontSize: 14, marginBottom: 12 },
});
