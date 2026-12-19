import { View, StyleSheet, Platform } from 'react-native';
import Svg, { Path, Rect, Circle, G } from 'react-native-svg';
import { useTheme } from '@/hooks/useTheme';
import type { ClipboardContent, HistoryItem } from '@/types/clipboard';
import { ClipboardTypeIcon } from './ClipboardTypeIcon';
import { isLink } from './historyBrowse';

interface Props {
  item: Pick<ClipboardContent, 'type' | 'text' | 'fileName'> & Pick<HistoryItem, 'dataName'>;
  compact?: boolean;
}

/** 用同一套线宽、折角和双色填充区分内容类型。 */
export function ClipboardBadge({ item, compact }: Props) {
  const {
    theme: { colors: c },
  } = useTheme();
  const type = isLink(item) ? 'Link' : item.type;
  const tones = {
    Text: c.recordText,
    Link: c.recordLink,
    Group: c.recordFile,
    File: c.recordFile,
    Image: c.recordImage,
  };
  const fileName = type === 'File' ? item.fileName || item.text || item.dataName : undefined;
  return (
    <ClipboardTypeBadge type={type} fileName={fileName} tint={tones[type]} compact={compact} />
  );
}

type GlyphProps = {
  type: ClipboardContent['type'] | 'Link';
  fileName?: string;
  tint: string;
};

/** 历史列表和配色预览共用同一套类型图标。 */
export function ClipboardTypeBadge({
  type,
  fileName,
  tint,
  compact,
}: GlyphProps & { compact?: boolean }) {
  return (
    <View style={[styles.tile, compact && styles.small, { backgroundColor: tint + '19' }]}>
      <ClipboardTypeGlyph type={type} fileName={fileName} tint={tint} size={compact ? 20 : 23} />
    </View>
  );
}

/** 缩略图占位与类型徽标复用同一图形，无需叠加第二层底色。 */
export function ClipboardTypeGlyph({ type, fileName, tint, size }: GlyphProps & { size: number }) {
  if (type === 'File' || type === 'Group') {
    return <ClipboardTypeIcon type={type} fileName={fileName} size={size} color={tint} />;
  }
  const glyph = () => {
    switch (type) {
      case 'Text':
        return (
          <>
            <Rect
              transform="translate(4 3)"
              width="16"
              height="18"
              rx="3"
              fill={tint}
              fillOpacity={0.1}
            />
            <Path d="M8 8h8M8 12h8M8 16h5" />
          </>
        );
      case 'Link':
        return (
          <G strokeWidth="2">
            <Path d="M10 13.9a4.8 4.8 0 0 1 0-6.8l3-3a4.8 4.8 0 1 1 6.8 6.8l-1.6 1.6" />
            <Path
              d="M14 10.1a4.8 4.8 0 0 1 0 6.8l-3 3a4.8 4.8 0 1 1-6.8-6.8l1.6-1.6"
              strokeOpacity={0.78}
            />
          </G>
        );
      case 'Image':
        return (
          <>
            {/* 文本切为图片时 iOS 会复用矩形，显式清除文本底色，避免继承到 SVG 默认黑色。 */}
            <Rect transform="translate(2.5 4)" width="19" height="16" rx="3" fill="none" />
            <Circle cx="8" cy="9" r="1.4" fill={tint} stroke="none" />
            <Path d="m3 17 5-5 3 3 5-6 5 6v2q0 3-3 3H6q-3 0-3-3Z" fill={tint} fillOpacity={0.15} />
          </>
        );
    }
  };
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={tint}
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {glyph()}
    </Svg>
  );
}
const styles = StyleSheet.create({
  tile: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    width: 38,
    height: 38,
    borderRadius: Platform.OS === 'android' ? 10 : 12,
  },
  small: { width: 32, height: 32, borderRadius: 10 },
});

/** 列表缩略图和类型图标共用外框，预览退场时也使用同一圆角。 */
export const clipboardBadgeFrame = styles.tile;
