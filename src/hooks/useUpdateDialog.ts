import { useCallback } from 'react';
import { Alert, Platform } from 'react-native';
import { useTranslation } from 'react-i18next';
import { APP_VERSION } from '@/constants';
import { shareFile } from '@/utils/fileActions';
import { updateService } from '@/services/update';
import type { UpdateCheckResult } from '@/utils/update';
import type { MessageType } from '@/components/MessageToast';

type ShowMessage = (text: string, type: MessageType) => void;

/** iOS 下载完成后由用户选择是否分享，Android 继续使用系统安装器。 */
export function useUpdateDialog(showMessage: ShowMessage) {
  const { t } = useTranslation();

  const showUpdateDialog = useCallback(
    (result: UpdateCheckResult, preferCached = false) => {
      const { channel, latestVersion, releaseNotes, assets } = result;
      const message = releaseNotes
        ? 'settings.newVersionMessageWithChannel'
        : 'settings.newVersionMessageNoNotesWithChannel';
      const body = t(message, {
        newVersion: latestVersion,
        currentVersion: APP_VERSION,
        channel: channel === 'github' ? 'GitHub' : 'Gitee',
        notes: releaseNotes,
      });

      const openUpdate = async (cacheOnly: boolean) => {
        try {
          const file = cacheOnly
            ? await updateService.useCachedUpdate(result)
            : await updateService.downloadUpdate(channel, latestVersion, assets);
          if (file === 'cacheMiss') {
            showPrompt();
            return;
          }
          if (file) {
            Alert.alert(t('quickTile.fileDownloaded'), file.name, [
              { text: t('common.cancel'), style: 'cancel' },
              {
                text: t('clipboard.share'),
                onPress: () => {
                  void shareFile(file.uri, file.name).catch(() =>
                    showMessage(t('history.shareFailed'), 'error')
                  );
                },
              },
            ]);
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

      const showPrompt = () => {
        Alert.alert(t('settings.newVersionTitle'), body, [
          { text: t('common.later'), style: 'cancel' },
          {
            text: Platform.OS === 'ios' ? t('clipboard.download') : t('settings.updateNow'),
            onPress: () => void openUpdate(false),
          },
        ]);
      };

      if (preferCached) {
        void openUpdate(true);
      } else {
        showPrompt();
      }
    },
    [showMessage, t]
  );

  return { showUpdateDialog };
}
