import { SettingDropdown, SettingsSection, SettingSwitch } from '@/components/settings';
import { useI18n } from '@/hooks/useI18n';
import { useTheme } from '@/hooks/useTheme';
import type { Language } from '@/i18n';
import { useSettingsStore } from '@/stores';
import type { ThemeMode } from '@/theme';
import { setExcludeFromRecents } from 'native-util';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { accentSeeds, accents, isCustomAccent } from '@/theme/accent';
import { Check, ChevronRight, Sliders } from 'react-native-feather';
import { Platform, StyleSheet, Text, View, Pressable } from 'react-native';
import { WidgetStyleSetting } from './WidgetStyleSetting';
import type { SettingsModuleProps } from './types';

/** 语言、主题和最近任务显示设置。 */
export const AppearanceSettings = ({
  showMessage,
  onCustomAccent,
}: SettingsModuleProps & { onCustomAccent: () => void }) => {
  const {
    theme,
    themeMode,
    setThemeMode,
    accent,
    setAccent,
    autoOptimizeAccent,
    setAutoOptimizeAccent,
  } = useTheme();

  const { t } = useTranslation();

  const { language: currentLanguage, systemLanguage, setLanguage } = useI18n();

  const { config, updateModule } = useSettingsStore();

  const [localHideFromRecents, setLocalHideFromRecents] = useState(
    config?.hideFromRecents ?? false
  );

  useEffect(() => {
    setLocalHideFromRecents(config?.hideFromRecents ?? false);
  }, [config?.hideFromRecents]);

  const custom = isCustomAccent(accent);
  const themeOptions: { label: string; value: ThemeMode }[] = [
    { label: t('settings.themeAuto'), value: 'auto' },
    { label: t('settings.themeLight'), value: 'light' },
    { label: t('settings.themeDark'), value: 'dark' },
  ];

  // 语言选项：zh/en label 用 native 名称（中文/English），auto label 跟随 UI 语言并标注当前系统语言
  const langNativeNames: Record<string, string> = {
    zh: t('settings.languageZh'),
    en: t('settings.languageEn'),
  };

  const languageOptions: { label: string; value: Language }[] = [
    {
      label: `${t('settings.languageAuto')}（${
        langNativeNames[systemLanguage] ?? systemLanguage
      }）`,
      value: 'auto',
    },
    { label: langNativeNames['zh'] ?? t('settings.languageZh'), value: 'zh' as Language },
    { label: 'English', value: 'en' },
  ];

  // 处理切换最近任务隐藏
  const handleToggleHideFromRecents = async (enabled: boolean) => {
    setLocalHideFromRecents(enabled);
    try {
      if (Platform.OS === 'android') {
        setExcludeFromRecents(enabled);
      }
      await updateModule('appearance', { hideFromRecents: enabled });
    } catch (error: unknown) {
      setLocalHideFromRecents(!enabled);
      showMessage(error instanceof Error ? error.message : t('common.setFailed'), 'error');
    }
  };
  return (
    <SettingsSection title={t('settings.appearanceSection')}>
      <SettingDropdown
        label={t('settings.language')}
        options={languageOptions}
        value={currentLanguage}
        onChange={(value) => setLanguage(value)}
      />

      <SettingDropdown
        label={t('settings.theme')}
        options={themeOptions}
        value={themeMode}
        onChange={(value) => setThemeMode(value)}
      />

      <View style={[styles.palette, { borderBottomColor: theme.colors.divider }]}>
        <View style={styles.heading}>
          <Text style={[styles.title, { color: theme.colors.text }]}>{t('settings.accent')}</Text>
          <Text style={{ color: custom ? theme.colors.textSecondary : theme.colors.recordAction }}>
            {custom ? t('settings.customColorTheme') : t(`settings.accentColors.${accent}`)}
          </Text>
        </View>
        <View style={styles.swatches} accessibilityRole="radiogroup">
          {accents.map((color) => {
            const checked = accent === color;
            const seed = accentSeeds[color];
            return (
              <Pressable
                key={color}
                accessibilityRole="radio"
                accessibilityState={{ checked }}
                accessibilityLabel={t(`settings.accentColors.${color}`)}
                onPress={() => setAccent(color)}
                style={styles.target}
              >
                <View
                  style={[
                    styles.ring,
                    { borderColor: checked ? theme.colors.recordAction : theme.colors.transparent },
                  ]}
                >
                  <View style={[styles.dot, { backgroundColor: seed }]}>
                    {checked && (
                      <Check width={18} height={18} strokeWidth={3} color={theme.colors.white} />
                    )}
                  </View>
                </View>
              </Pressable>
            );
          })}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: custom }}
          onPress={onCustomAccent}
          style={styles.custom}
        >
          {custom ? (
            <View
              style={[styles.sample, { backgroundColor: accent, borderColor: theme.colors.border }]}
            />
          ) : (
            <Sliders width={20} height={20} color={theme.colors.recordAction} />
          )}
          <Text style={[styles.customLabel, { color: theme.colors.text }]}>
            {t('settings.customAccent')}
          </Text>
          {custom && <Check width={18} height={18} strokeWidth={2.5} color={theme.colors.text} />}
          <ChevronRight width={18} height={18} color={theme.colors.textSecondary} />
        </Pressable>
      </View>

      <SettingSwitch
        label={t('settings.autoOptimizeAccent')}
        description={t('settings.autoOptimizeAccentDesc')}
        value={autoOptimizeAccent}
        onChange={setAutoOptimizeAccent}
      />

      {(Platform.OS === 'android' || Platform.OS === 'ios') && (
        <WidgetStyleSetting showMessage={showMessage} />
      )}

      {Platform.OS === 'android' && (
        <SettingSwitch
          label={t('settings.hideFromRecents')}
          description={t('settings.hideFromRecentsDesc')}
          value={localHideFromRecents}
          onChange={handleToggleHideFromRecents}
        />
      )}
    </SettingsSection>
  );
};

const styles = StyleSheet.create({
  palette: {
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  custom: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 12 },
  customLabel: { flex: 1, fontSize: 16 },
  sample: { width: 20, height: 20, borderWidth: StyleSheet.hairlineWidth, borderRadius: 10 },
  heading: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
  },
  title: { fontSize: 16 },
  swatches: {
    marginTop: 6,
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    marginHorizontal: -5,
  },
  target: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  ring: { padding: 3, borderRadius: 20, borderWidth: 2 },
  dot: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
});
