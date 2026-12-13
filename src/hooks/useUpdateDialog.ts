import { useCallback } from 'react';
import { Alert, Linking, Platform } from 'react-native';
import { useTranslation } from 'react-i18next';
import { APP_VERSION } from '@/constants';
import { updateService } from '@/services/update';
import type { UpdateCheckResult } from '@/utils/update';
import type { MessageType } from '@/components/MessageToast';

type ShowMessage = (text: string, type: MessageType) => void;

/** iOS 打开本次检查对应的发行页，Android 使用应用内下载和安装。 */
export function useUpdateDialog(showMessage: ShowMessage) {
  const { t } = useTranslation();

  const showUpdateDialog = useCallback(
    (result: UpdateCheckResult) => {
      const { channel, latestVersion, releaseNotes, assets, releaseUrl } = result;
      const message = releaseNotes
        ? 'settings.newVersionMessageWithChannel'
        : 'settings.newVersionMessageNoNotesWithChannel';
      const body = t(message, {
        newVersion: latestVersion,
        currentVersion: APP_VERSION,
        channel: channel === 'github' ? 'GitHub' : 'Gitee',
        notes: releaseNotes,
      });

      const openUpdate = async () => {
        try {
          if (Platform.OS === 'ios') {
            await Linking.openURL(releaseUrl);
          } else {
            await updateService.downloadAndInstall(channel, latestVersion, assets);
          }
        } catch (error) {
          if (error instanceof Error && error.name === 'AbortError') {
            return;
          }
          showMessage(
            error instanceof Error ? error.message : t('common.operationFailed'),
            'error'
          );
        }
      };

      Alert.alert(t('settings.newVersionTitle'), body, [
        { text: t('common.later'), style: 'cancel' },
        {
          text: Platform.OS === 'ios' ? t('common.view') : t('settings.updateNow'),
          onPress: () => void openUpdate(),
        },
      ]);
    },
    [showMessage, t]
  );

  return { showUpdateDialog };
}
