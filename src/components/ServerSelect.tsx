import { useRef, useState } from 'react';
import {
  AccessibilityInfo,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type ViewInstance,
} from 'react-native';
import { BottomSheetOverlay, BottomSheetScrollView } from './BottomSheetOverlay';
import { Check, ChevronDown } from 'react-native-feather';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/hooks/useTheme';
import type { ServerConfig } from '@/types/api';

interface ServerSelectProps {
  servers: ServerConfig[];
  selectedServerId?: string;
  onSelect: (serverId: string) => void;
  hasError?: boolean;
  testID?: string;
}

const serverLabel = (server: ServerConfig) => server.name || server.url;

export const ServerSelect = ({
  servers,
  selectedServerId,
  onSelect,
  hasError = false,
  testID = 'server-select',
}: ServerSelectProps) => {
  const { theme } = useTheme();
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);
  const field = useRef<ViewInstance>(null);
  const closing = useRef(false);
  const pendingServer = useRef<string | undefined>(undefined);
  const selectedServer = servers.find((server) => server.id === selectedServerId);

  const close = (serverId?: string) => {
    if (closing.current) {
      return;
    }
    closing.current = true;
    pendingServer.current = serverId;
    setVisible(false);
  };

  const finishClose = () => {
    closing.current = false;
    const serverId = pendingServer.current;
    pendingServer.current = undefined;
    if (serverId !== undefined) {
      onSelect(serverId);
    }
  };

  const restoreFocus = () => {
    if (field.current) {
      AccessibilityInfo.sendAccessibilityEvent(field.current, 'focus');
    }
  };

  return (
    <>
      <TouchableOpacity
        ref={field}
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={t('networkAutoSwitch.selectServer')}
        disabled={servers.length === 0}
        style={[
          styles.field,
          {
            backgroundColor: theme.colors.background,
            borderColor: hasError ? theme.colors.error : theme.colors.divider,
          },
          servers.length === 0 && styles.disabled,
        ]}
        onPress={() => setVisible(true)}
      >
        <Text
          numberOfLines={1}
          style={[
            styles.fieldText,
            { color: selectedServer ? theme.colors.text : theme.colors.textTertiary },
          ]}
        >
          {selectedServer
            ? serverLabel(selectedServer)
            : t('networkAutoSwitch.selectServerPlaceholder')}
        </Text>
        <ChevronDown color={theme.colors.textSecondary} width={20} height={20} />
      </TouchableOpacity>

      <BottomSheetOverlay
        visible={visible}
        onRequestClose={() => close()}
        title={t('networkAutoSwitch.selectServer')}
        onDismiss={finishClose}
        onRestoreAccessibilityFocus={restoreFocus}
      >
        <BottomSheetScrollView
          bounces={false}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.options}
        >
          {servers.map((server) => {
            if (!server.id) {
              return null;
            }
            const selected = server.id === selectedServerId;
            return (
              <TouchableOpacity
                key={server.id}
                testID={`${testID}-option-${server.id}`}
                accessibilityRole="radio"
                accessibilityLabel={serverLabel(server)}
                accessibilityState={{ checked: selected }}
                style={[
                  styles.option,
                  {
                    backgroundColor: selected ? `${theme.colors.primary}14` : theme.colors.surface,
                  },
                ]}
                onPress={() => close(server.id)}
              >
                <View style={styles.optionText}>
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.optionName,
                      { color: selected ? theme.colors.primary : theme.colors.text },
                    ]}
                  >
                    {serverLabel(server)}
                  </Text>
                  {!!server.name && (
                    <Text
                      numberOfLines={1}
                      style={[styles.optionUrl, { color: theme.colors.textTertiary }]}
                    >
                      {server.url}
                    </Text>
                  )}
                </View>
                <View
                  style={[
                    styles.selection,
                    {
                      borderColor: selected ? theme.colors.primary : theme.colors.divider,
                      backgroundColor: selected ? theme.colors.primary : theme.colors.surface,
                    },
                  ]}
                >
                  {selected && <Check color={theme.colors.onPrimary} width={15} height={15} />}
                </View>
              </TouchableOpacity>
            );
          })}
        </BottomSheetScrollView>
      </BottomSheetOverlay>
    </>
  );
};

const styles = StyleSheet.create({
  field: {
    minHeight: 46,
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  fieldText: { flex: 1, fontSize: 15 },
  disabled: { opacity: 0.55 },
  options: { paddingHorizontal: 12, paddingBottom: 4, gap: 4 },
  option: {
    minHeight: 60,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  optionText: { flex: 1 },
  optionName: { fontSize: 15, fontWeight: '600' },
  optionUrl: { fontSize: 12, marginTop: 3 },
  selection: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
