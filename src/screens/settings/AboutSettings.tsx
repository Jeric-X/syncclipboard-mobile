import {
  SettingAction,
  SettingDropdown,
  SettingItem,
  SettingsSection,
  SettingSwitch,
} from '@/components/settings';
import { APP_VERSION, ENABLE_BUILTIN_UPDATE } from '@/constants';
import { useTheme } from '@/hooks/useTheme';
import { useUpdateDialog } from '@/hooks/useUpdateDialog';
import { updateService } from '@/services/update';
import { useUpdateServiceStore } from '@/serviceState/UpdateState';
import { useSettingsStore } from '@/stores';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Linking, TouchableOpacity } from 'react-native';
import type { SettingsModuleProps } from './types';

/** 应用信息、更新检查和下载操作。 */
export const AboutSettings = ({ showMessage }: SettingsModuleProps) => {
  const { theme } = useTheme();
  const { t, i18n } = useTranslation();
  const versionLabel = `${t('settings.version')} ${APP_VERSION}`;
  const privacyPolicyUrl =
    i18n.resolvedLanguage === 'zh'
      ? 'https://syncclipboard.top/privacy'
      : 'https://syncclipboard.top/en/privacy';

  return (
    <SettingsSection title={t('settings.aboutSection')}>
      {ENABLE_BUILTIN_UPDATE ? (
        <UpdateSettings versionLabel={versionLabel} showMessage={showMessage} />
      ) : (
        <SettingItem label={versionLabel} />
      )}

      <SettingItem
        label={t('settings.privacyPolicy')}
        onPress={() => {
          void Linking.openURL(privacyPolicyUrl).catch(() =>
            showMessage(t('history.openFailed'), 'error')
          );
        }}
      >
        <MaterialCommunityIcons name="open-in-new" size={22} color={theme.colors.textTertiary} />
      </SettingItem>

      <SettingItem description={t('settings.openSource')}>
        <TouchableOpacity
          onPress={() => Linking.openURL('https://github.com/Jeric-X/syncclipboard-mobile')}
          hitSlop={{ top: 10, right: 10, bottom: 10, left: 10 }}
        >
          <MaterialCommunityIcons name="github" size={24} color={theme.colors.textTertiary} />
        </TouchableOpacity>
      </SettingItem>
    </SettingsSection>
  );
};

const UpdateSettings = ({
  versionLabel,
  showMessage,
}: SettingsModuleProps & { versionLabel: string }) => {
  const { t } = useTranslation();

  const { config, setAutoCheckUpdate, setUpdateToBeta, setUpdateChannel } = useSettingsStore();

  const { showUpdateDialog } = useUpdateDialog(showMessage);

  const [localAutoCheckUpdateEnabled, setLocalAutoCheckUpdateEnabled] = useState(
    config?.autoCheckUpdate ?? true
  );

  const [localUpdateToBetaEnabled, setLocalUpdateToBetaEnabled] = useState(
    config?.updateToBeta ?? false
  );

  const [localUpdateChannel, setLocalUpdateChannel] = useState<'github' | 'gitee'>(
    config?.updateChannel ?? 'github'
  );

  const {
    isChecking: isCheckingUpdate,
    availableUpdate,
    isDownloading,
    downloadProgress,
  } = useUpdateServiceStore();

  // 当配置中的autoCheckUpdate值变化时，更新本地状态
  useEffect(() => {
    setLocalAutoCheckUpdateEnabled(config?.autoCheckUpdate ?? true);
  }, [config?.autoCheckUpdate]);

  useEffect(() => {
    setLocalUpdateToBetaEnabled(config?.updateToBeta ?? false);
  }, [config?.updateToBeta]);

  useEffect(() => {
    setLocalUpdateChannel(config?.updateChannel ?? 'github');
  }, [config?.updateChannel]);

  // 处理切换自动检查更新
  const handleToggleAutoCheckUpdate = async (enabled: boolean) => {
    setLocalAutoCheckUpdateEnabled(enabled);
    try {
      await setAutoCheckUpdate(enabled);
    } catch (error: unknown) {
      setLocalAutoCheckUpdateEnabled(!enabled);
      showMessage(error instanceof Error ? error.message : t('common.setFailed'), 'error');
    }
  };

  // 处理切换更新到测试版
  const handleToggleUpdateToBeta = async (enabled: boolean) => {
    setLocalUpdateToBetaEnabled(enabled);
    try {
      await setUpdateToBeta(enabled);
    } catch (error: unknown) {
      setLocalUpdateToBetaEnabled(!enabled);
      showMessage(error instanceof Error ? error.message : t('common.setFailed'), 'error');
    }
  };

  const handleToggleUpdateChannel = async (channel: 'github' | 'gitee') => {
    updateService.reset();

    setLocalUpdateChannel(channel);
    try {
      await setUpdateChannel(channel);
    } catch (error: unknown) {
      setLocalUpdateChannel(channel === 'github' ? 'gitee' : 'github');
      showMessage(error instanceof Error ? error.message : t('common.setFailed'), 'error');
    }
  };

  // 执行更新检查逻辑
  const runUpdateCheck = async (showNoUpdateToast: boolean, includeBeta?: boolean) => {
    try {
      const result = await updateService.checkForUpdates(includeBeta);
      if (result.hasUpdate) {
        showUpdateDialog(result);
      } else if (showNoUpdateToast) {
        showMessage(t('settings.alreadyLatest'), 'success');
      }
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') return;
      if (showNoUpdateToast) {
        showMessage(t('settings.checkUpdateFailed'), 'error');
      }
    }
  };

  // 取消更新检查
  const handleCancelUpdateCheck = () => {
    updateService.cancelCheck();
    showMessage(t('settings.updateCheckCancelled'), 'info');
  };

  // Android 优先安装已缓存的 APK。
  const handleUpdateButtonPress = async () => {
    if (isDownloading || !availableUpdate) {
      return;
    }

    try {
      const { latestVersion, assets } = availableUpdate;
      const installed = await updateService.installCachedUpdate(latestVersion, assets);
      if (!installed) {
        showUpdateDialog(availableUpdate);
      }
    } catch (error) {
      showMessage(error instanceof Error ? error.message : t('common.operationFailed'), 'error');
    }
  };

  // 取消下载对话框
  const handleCancelDownload = () => {
    Alert.alert(t('settings.cancelDownloadTitle'), t('settings.cancelDownloadMessage'), [
      { text: t('settings.continueDownload'), style: 'cancel' },
      {
        text: t('settings.cancelDownloadTitle'),
        style: 'destructive',
        onPress: () => {
          updateService.cancelDownload();
          showMessage(t('settings.downloadCanceled'), 'info');
        },
      },
    ]);
  };
  const downloadingLabel =
    downloadProgress < 0
      ? t('history.downloadingProgress', { progress: '…' })
      : t('settings.downloadingUpdate', { percent: Math.round(downloadProgress * 100) });

  return (
    <>
      <SettingAction
        label={versionLabel}
        buttonText={
          isCheckingUpdate
            ? t('settings.checkingUpdate')
            : isDownloading
              ? downloadingLabel
              : availableUpdate
                ? t('settings.updateAvailable', { version: availableUpdate.latestVersion })
                : t('settings.checkUpdate')
        }
        buttonStyle={isDownloading || availableUpdate ? 'primary' : 'secondary'}
        onPress={() => {
          if (isCheckingUpdate) {
            handleCancelUpdateCheck();
          } else if (isDownloading) {
            handleCancelDownload();
          } else if (availableUpdate) {
            void handleUpdateButtonPress();
          } else {
            runUpdateCheck(true, localUpdateToBetaEnabled);
          }
        }}
      />

      <SettingSwitch
        label={t('settings.autoCheckUpdate')}
        value={localAutoCheckUpdateEnabled}
        onChange={handleToggleAutoCheckUpdate}
      />

      <SettingSwitch
        label={t('settings.updateToBeta')}
        value={localUpdateToBetaEnabled}
        onChange={handleToggleUpdateToBeta}
      />

      <SettingDropdown
        label={t('settings.updateChannel')}
        options={[
          { label: 'Gitee', value: 'gitee' as const },
          { label: 'GitHub', value: 'github' as const },
        ]}
        value={localUpdateChannel}
        onChange={(value) => handleToggleUpdateChannel(value)}
      />
    </>
  );
};
