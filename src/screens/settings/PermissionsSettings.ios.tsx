import { SettingAction, SettingsSection } from '@/components/settings';
import React from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Linking, Platform } from 'react-native';

/** iOS 的跨 App 粘贴选项由用户在系统设置中查看和更改。 */
export const PermissionsSettings = () => {
  const { t } = useTranslation();
  const version = Number.parseFloat(String(Platform.Version));
  const settingsPath = version >= 18 ? 'pasteSettingsPath' : 'pasteSettingsLegacyPath';

  return (
    <SettingsSection title={t('settings.pasteFromOtherApps')}>
      <SettingAction
        label={t(`settings.${settingsPath}`)}
        description={t('settings.pasteSettingsHint')}
        buttonText={t('networkAutoSwitch.openSettings')}
        buttonStyle="secondary"
        onPress={() => Linking.openSettings().catch(() => Alert.alert(t('common.operationFailed')))}
        showBorder={false}
      />
    </SettingsSection>
  );
};
