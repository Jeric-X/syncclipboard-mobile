import { SettingAction } from '@/components/settings';
import { useTheme } from '@/hooks/useTheme';
import React from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Linking, Platform, StyleSheet, View } from 'react-native';

/** iOS 的跨 App 粘贴选项由用户在系统设置中查看和更改。 */
export const PermissionsSettings = () => {
  const { t } = useTranslation();
  const { theme } = useTheme();
  const version = Number.parseFloat(String(Platform.Version));
  const settingsPath = version >= 18 ? 'pasteSettingsPath' : 'pasteSettingsLegacyPath';

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: theme.colors.surface, borderColor: theme.colors.divider },
      ]}
    >
      <SettingAction
        label={t('settings.pasteSettingsTitle')}
        description={[t(`settings.${settingsPath}`), t('settings.pasteSettingsHint')].join('\n')}
        buttonText={t('nav.settings')}
        buttonStyle="secondary"
        onPress={() => Linking.openSettings().catch(() => Alert.alert(t('common.operationFailed')))}
        showBorder={false}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    marginTop: 20,
    marginHorizontal: 16,
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 1,
  },
});
