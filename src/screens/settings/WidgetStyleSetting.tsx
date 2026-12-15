import { NavigationOverlay } from '@/components/NavigationOverlay';
import { SettingItem } from '@/components/settings';
import { useTheme } from '@/hooks/useTheme';
import { getWidgetAppearance, setWidgetStyle, type WidgetAppearance } from 'native-util';
import { Image, useImage } from 'expo-image';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { CheckCircle, ChevronRight } from 'react-native-feather';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { SettingsModuleProps } from './types';

const styles = [
  'classic',
  'midnight',
  'mist',
  'blue',
  'keys',
  'lake',
  'orbit',
  'cats',
  'vinyl',
  'pixel',
  'porcelain',
  'airmail',
  'koi',
  'solar',
  'pocket',
  'jelly',
  'poster',
  'clouds',
] as const;

type WidgetStyle = (typeof styles)[number];

function getStyle(appearance: WidgetAppearance): WidgetStyle {
  return styles.find((id) => id === appearance.style) ?? 'classic';
}

interface PreviewProps {
  appearance: WidgetAppearance;
  id: WidgetStyle;
  singles?: boolean;
}

/** 与桌面共用图稿。前四行为常规尺寸，后四行为 Android 紧凑版，每种语言各两行。 */
function Preview({ appearance, id, singles = false }: PreviewProps) {
  const sizeOffset = Platform.OS === 'android' ? 4 : 0;
  const languageOffset = appearance.simplifiedChinese ? 0 : 2;
  const row = sizeOffset + languageOffset + Number(singles);
  const uri = `${appearance.artworkRoot}${id}.jpg`;
  // 选择器只解码缩略图，两个单按钮复用同一个原生图片对象。
  const preview = useImage(
    uri,
    singles ? { maxWidth: 490, maxHeight: 1837 } : { maxWidth: 280, maxHeight: 1050 }
  );
  const image = (right: boolean) => (
    <Image
      accessible={false}
      source={preview}
      contentFit="fill"
      style={[
        layout.image,
        singles && layout.singleImage,
        right ? layout.right : layout.left,
        { top: `${-row * 100}%` },
      ]}
    />
  );
  if (singles) {
    return (
      <View style={layout.singles}>
        <View style={layout.single}>{image(false)}</View>
        <View style={layout.single}>{image(true)}</View>
      </View>
    );
  }
  return <View style={layout.dual}>{image(false)}</View>;
}

/** 预览只在弹窗中切换，确认后持久化一次并刷新全部桌面实例。 */
export function WidgetStyleSetting({
  showMessage,
  showBorder,
}: SettingsModuleProps & { showBorder?: boolean }) {
  const {
    theme: { colors },
  } = useTheme();
  const { t } = useTranslation();
  const [appearance, setAppearance] = useState(getWidgetAppearance);
  const [draft, setDraft] = useState<WidgetStyle | null>(null);
  const [saving, setSaving] = useState(false);
  const current = getStyle(appearance);
  const name = (id: WidgetStyle) => t(`settings.widgetStyles.${id}`);

  const open = () => {
    const latest = getWidgetAppearance();
    setAppearance(latest);
    setDraft(getStyle(latest));
  };

  const close = () => {
    if (!saving) {
      setDraft(null);
    }
  };

  const apply = async () => {
    if (!draft || saving) {
      return;
    }
    setSaving(true);
    try {
      await setWidgetStyle(draft);
      setAppearance({ ...appearance, style: draft });
    } catch (error) {
      showMessage(error instanceof Error ? error.message : t('common.setFailed'), 'error');
    } finally {
      setDraft(null);
      setSaving(false);
    }
  };

  return (
    <>
      <SettingItem label={t('settings.widgetStyle')} onPress={open} showBorder={showBorder}>
        <Text style={[layout.value, { color: colors.textSecondary }]}>{name(current)}</Text>
        <ChevronRight color={colors.textTertiary} width={18} height={18} />
      </SettingItem>
      {draft && (
        <NavigationOverlay onRequestClose={close}>
          <SafeAreaView style={[layout.root, { backgroundColor: colors.background }]}>
            <View style={layout.bar}>
              <Pressable
                style={layout.action}
                disabled={saving}
                onPress={close}
                accessibilityRole="button"
                hitSlop={10}
              >
                <Text style={[layout.button, { color: colors.primary }]}>{t('common.cancel')}</Text>
              </Pressable>
              <Text
                numberOfLines={2}
                accessibilityRole="header"
                style={[layout.heading, { color: colors.text }]}
              >
                {t('settings.widgetStyle')}
              </Text>
              <Pressable
                style={layout.action}
                disabled={saving}
                onPress={apply}
                accessibilityRole="button"
                hitSlop={10}
              >
                <Text style={[layout.button, { color: colors.primary }]}>
                  {t('settings.applyWidgetStyle')}
                </Text>
              </Pressable>
            </View>
            <FlatList
              style={layout.list}
              data={styles}
              numColumns={2}
              initialNumToRender={4}
              windowSize={3}
              keyExtractor={(item) => item}
              extraData={draft}
              contentContainerStyle={layout.content}
              columnWrapperStyle={layout.row}
              ListHeaderComponent={
                <View style={layout.header}>
                  <Preview key={draft} id={draft} appearance={appearance} singles />
                  <Text style={[layout.hint, { color: colors.textSecondary }]}>
                    {t('settings.widgetStyleHint')}
                  </Text>
                </View>
              }
              renderItem={({ item }) => {
                const selected = item === draft;
                return (
                  <Pressable
                    disabled={saving}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    accessibilityLabel={name(item)}
                    onPress={() => setDraft(item)}
                    style={[
                      layout.card,
                      {
                        backgroundColor: colors.surface,
                        borderColor: selected ? colors.primary : colors.divider,
                      },
                    ]}
                  >
                    <Preview id={item} appearance={appearance} />
                    <View style={layout.caption}>
                      <Text
                        numberOfLines={1}
                        style={[layout.title, { color: selected ? colors.primary : colors.text }]}
                      >
                        {name(item)}
                      </Text>
                      {selected && <CheckCircle width={16} height={16} color={colors.primary} />}
                    </View>
                  </Pressable>
                );
              }}
            />
          </SafeAreaView>
        </NavigationOverlay>
      )}
    </>
  );
}

const layout = StyleSheet.create({
  root: { flex: 1 },
  value: { marginRight: 6, fontSize: 16, maxWidth: '48%' },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    padding: 18,
  },
  heading: { fontWeight: '600', fontSize: 17, flexShrink: 1, textAlign: 'center' },
  action: { maxWidth: '32%' },
  button: { fontWeight: '500', fontSize: 16 },
  list: { width: '100%', maxWidth: 620, alignSelf: 'center' },
  header: { alignItems: 'center', gap: 12 },
  hint: { fontSize: 13, textAlign: 'center', marginBottom: 6 },
  content: { paddingHorizontal: 16, paddingBottom: 20, gap: 12 },
  row: { gap: 12 },
  card: { flex: 1, borderWidth: 2, padding: 6, borderRadius: 18 },
  caption: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingTop: 9,
    paddingBottom: 4,
  },
  title: { fontSize: 14, fontWeight: '500', flexShrink: 1 },
  dual: { width: '100%', aspectRatio: 350 / 164, borderRadius: 11, overflow: 'hidden' },
  singles: { width: 230, flexDirection: 'row', justifyContent: 'space-between' },
  single: { width: 108, height: 108, borderRadius: 20, overflow: 'hidden' },
  image: { position: 'absolute', width: '100%', height: '800%' },
  left: { left: 0 },
  right: { right: 0 },
  singleImage: { width: `${(350 / 164) * 100}%` },
});
