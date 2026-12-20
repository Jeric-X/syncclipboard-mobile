import { MessageToast } from '@/components/MessageToast';
import { SettingItem } from '@/components/settings';
import { useMessageToast } from '@/hooks/useMessageToast';
import { useTheme } from '@/hooks/useTheme';
import { TabBarSafeArea } from '@/navigation/TabBarSafeArea';
import { getWidgetAppearance, setWidgetStyle, type WidgetAppearance } from 'native-util';
import { Image, useImage } from 'expo-image';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { CheckCircle, ChevronRight } from 'react-native-feather';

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
  const uri = `${appearance.artworkRoot}${id}.webp`;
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

/** 外观设置中的小组件入口只展示已保存的样式。 */
export function WidgetStyleSetting({
  onPress,
  showBorder,
}: {
  onPress: () => void;
  showBorder?: boolean;
}) {
  const {
    theme: { colors },
  } = useTheme();
  const { t } = useTranslation();
  const current = getStyle(getWidgetAppearance());

  return (
    <SettingItem
      label={t('settings.widgetStyle')}
      pressFeedback="highlight"
      onPress={onPress}
      showBorder={showBorder}
    >
      <Text numberOfLines={1} style={[layout.value, { color: colors.textSecondary }]}>
        {t(`settings.widgetStyles.${current}`)}
      </Text>
      <ChevronRight color={colors.textSecondary} width={18} height={18} />
    </SettingItem>
  );
}

/** 点选即更新预览并保存，失败时用设置页的横幅提示。 */
export function WidgetStyleScreen() {
  const {
    theme: { colors },
  } = useTheme();
  const { t } = useTranslation();
  const { message, showMessage, handleMessageShown } = useMessageToast();
  const [appearance, setAppearance] = useState(getWidgetAppearance);
  const current = getStyle(appearance);
  const name = (id: WidgetStyle) => t(`settings.widgetStyles.${id}`);

  const select = async (style: WidgetStyle) => {
    if (style === current) {
      return;
    }
    setAppearance({ ...appearance, style });
    try {
      await setWidgetStyle(style);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      showMessage(`${t('common.setFailed')} ${reason}`, 'error');
    }
  };

  return (
    <TabBarSafeArea right bottom={!!message}>
      <FlatList
        style={layout.list}
        contentInsetAdjustmentBehavior="automatic"
        data={styles}
        numColumns={2}
        initialNumToRender={4}
        windowSize={3}
        keyExtractor={(item) => item}
        extraData={current}
        contentContainerStyle={layout.content}
        columnWrapperStyle={layout.row}
        ListHeaderComponent={
          <View style={layout.header}>
            <Preview key={current} id={current} appearance={appearance} singles />
            <Text style={[layout.hint, { color: colors.textSecondary }]}>
              {t('settings.widgetStyleHint')}
            </Text>
          </View>
        }
        renderItem={({ item }) => {
          const selected = item === current;
          return (
            <Pressable
              accessibilityRole="radio"
              accessibilityState={{ checked: selected }}
              accessibilityLabel={name(item)}
              onPress={() => void select(item)}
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
      <MessageToast message={message} onMessageShown={handleMessageShown} />
    </TabBarSafeArea>
  );
}

const layout = StyleSheet.create({
  value: { marginRight: 6, fontSize: 16, maxWidth: '48%' },
  list: { width: '100%', maxWidth: 620, alignSelf: 'center' },
  header: { alignItems: 'center', gap: 12 },
  hint: { fontSize: 13, textAlign: 'center', marginBottom: 6 },
  content: { padding: 16, paddingBottom: 20, gap: 12 },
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
