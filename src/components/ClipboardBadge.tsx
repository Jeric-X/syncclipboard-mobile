import { View, StyleSheet, Platform } from 'react-native';
import Svg, { Path, Rect, Circle, G } from 'react-native-svg';
import { useTheme } from '@/hooks/useTheme';
import type { ClipboardContent } from '@/types/clipboard';
import { isLink } from './historyBrowse';

interface Props {
  item: Pick<ClipboardContent, 'type' | 'text'>;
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
  return <ClipboardTypeBadge type={type} tint={tones[type]} compact={compact} />;
}

/** 历史列表和配色预览共用同一套类型图标。 */
export function ClipboardTypeBadge({
  type,
  tint,
  compact,
}: {
  type: ClipboardContent['type'] | 'Link';
  tint: string;
  compact?: boolean;
}) {
  const size = compact ? 20 : 23;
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
            <Rect transform="translate(2.5 4)" width="19" height="16" rx="3" />
            <Circle cx="8" cy="9" r="1.4" fill={tint} stroke="none" />
            <Path d="m3 17 5-5 3 3 5-6 5 6v2q0 3-3 3H6q-3 0-3-3Z" fill={tint} fillOpacity={0.15} />
          </>
        );
      case 'Group':
        return (
          <Path
            d="M2 7V6q0-2 2-2h5l2.5 3H20q2 0 2 2v9q0 2-2 2H4q-2 0-2-2ZM3 10h18"
            fill={tint}
            fillOpacity={0.14}
          />
        );
      case 'File':
        return (
          <>
            <Path d="M5 5q0-2 2-2h7l5 5v11q0 2-2 2H7q-2 0-2-2Z" fill={tint} fillOpacity={0.08} />
            <Path d="M13 3v4q0 2 2 2h4M9 13h6M9 16.5h4" />
          </>
        );
    }
  };
  return (
    <View style={[styles.tile, compact && styles.small, { backgroundColor: tint + '19' }]}>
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
    </View>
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
