import React, { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import { Image, Pressable, StyleSheet, View, type ViewInstance } from 'react-native';
import { File } from 'expo-file-system';
import { Image as ExpoImage } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/hooks/useTheme';
import type { HistoryItem } from '@/types/clipboard';

export const HISTORY_TILE_PADDING = 2;

export const GridThumbnailDisplay = createContext<{
  layerFade: boolean;
  play: boolean;
  report: (hash: string, uri: string, displayed: boolean) => void;
} | null>(null);

/** 原生加载和显示事件可能先后到达。按 URI 挂载，始终以最近一次提交的可见状态为准。 */
function GridThumbnail({
  play,
  ...props
}: React.ComponentProps<typeof ExpoImage> & { play: boolean }) {
  const image = useRef<ExpoImage>(null);
  const [animated, setAnimated] = useState(false);
  const enabled = play && animated;
  const playback = useRef({ mounted: false, enabled: false, displayed: false });
  useLayoutEffect(() => {
    const state = playback.current;
    const view = image.current;
    state.mounted = true;
    state.enabled = enabled;
    if (enabled && state.displayed) {
      void view?.startAnimating().catch(() => {});
    }
    return () => {
      if (enabled && state.displayed) {
        // 快速滑动时，异步命令到达前原生视图可能已被移除。
        void view?.stopAnimating().catch(() => {});
      }
      state.mounted = false;
      state.enabled = false;
    };
  }, [enabled]);

  return (
    <ExpoImage
      {...props}
      ref={image}
      autoplay={false}
      onLoad={({ source }) => setAnimated(source.isAnimated === true)}
      onDisplay={() => {
        if (!playback.current.mounted) {
          return;
        }
        playback.current.displayed = true;
        props.onDisplay?.();
        if (playback.current.enabled) {
          void image.current?.startAnimating().catch(() => {});
        }
      }}
    />
  );
}

/** 仅在预览解码失败时检查附件，保留本地文件的分享和传输操作。 */
export function hasImageAttachment(item: HistoryItem): boolean {
  if (!item.fileUri) {
    return false;
  }
  return new File(item.fileUri).exists;
}

/** 网格裁切为方形，全屏预览保留图片比例。 */
export function HistoryImage({
  item,
  fullSize = false,
  measureBeforeDisplay,
  onError,
}: {
  item: HistoryItem;
  fullSize?: boolean;
  measureBeforeDisplay?: (size: { width: number; height: number }) => void;
  onError?: (item: HistoryItem) => void;
}) {
  const [failedItem, setFailedItem] = useState<HistoryItem>();
  const {
    theme: { colors },
  } = useTheme();
  const { t } = useTranslation();
  const display = useContext(GridThumbnailDisplay);
  const report = display?.report;
  const { profileHash, fileUri } = item;
  const failed = item === failedItem;
  useLayoutEffect(() => {
    if (!fileUri || !report) {
      return;
    }
    if (failed) {
      report(profileHash, fileUri, true);
    }
    return () => report(profileHash, fileUri, false);
  }, [failed, fileUri, profileHash, report]);
  const label = item.dataName || item.text || t('common.typeImage');
  if (fileUri && !failed) {
    const handleError = () => {
      setFailedItem(item);
      onError?.(item);
    };
    if (display && !fullSize) {
      return (
        <GridThumbnail
          key={fileUri}
          play={display.play}
          accessible={false}
          accessibilityLabel={label}
          style={StyleSheet.absoluteFill}
          source={{ uri: item.fileUri }}
          contentFit="cover"
          cachePolicy="memory"
          transition={display.layerFade ? 0 : 300}
          onDisplay={() => report?.(profileHash, fileUri, true)}
          enforceEarlyResizing
          onError={handleError}
        />
      );
    }
    return (
      <Image
        key={fileUri}
        accessible={fullSize}
        accessibilityLabel={label}
        style={[StyleSheet.absoluteFill, measureBeforeDisplay && styles.measuring]}
        source={{ uri: item.fileUri }}
        onLoad={
          measureBeforeDisplay &&
          (({ nativeEvent: { source } }) =>
            measureBeforeDisplay({ width: source.width, height: source.height }))
        }
        resizeMethod={fullSize ? 'resize' : 'auto'}
        resizeMode={fullSize ? 'contain' : 'cover'}
        onError={handleError}
      />
    );
  }
  return (
    <Ionicons
      name="image-outline"
      size={fullSize ? 40 : 24}
      color={fullSize ? colors.textTertiary : colors.textSecondary}
    />
  );
}

interface TileProps {
  item: HistoryItem;
  selecting: boolean;
  selected: boolean;
}

/** 捏合时可同时绘制两套列数，键盘和触摸始终由单独的命中区域处理。 */
export function HistoryImageTile({ item, selecting, selected }: TileProps) {
  const {
    theme: { colors },
  } = useTheme();
  return (
    <View style={styles.cell}>
      <View style={[styles.tile, { backgroundColor: colors.imagePlaceholder }]}>
        <HistoryImage item={item} />
        {selecting && (
          <View style={[styles.selection, { backgroundColor: colors.surface }]}>
            <Ionicons
              name={selected ? 'checkmark-circle' : 'ellipse-outline'}
              size={22}
              color={selected ? colors.primary : colors.textSecondary}
            />
          </View>
        )}
      </View>
    </View>
  );
}

export function HistoryImageHitTarget({
  item,
  selected,
  previewRef,
  onPress,
  onLongPress,
}: Pick<TileProps, 'item' | 'selected'> & {
  previewRef?: React.Ref<ViewInstance>;
  onPress: () => void;
  onLongPress: () => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.cell}>
      <Pressable
        ref={previewRef}
        style={styles.tile}
        accessibilityRole="button"
        accessibilityLabel={item.dataName || item.text || t('common.typeImage')}
        accessibilityState={{ selected }}
        onPress={onPress}
        onLongPress={onLongPress}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  measuring: { opacity: 0 },
  cell: { width: '100%', aspectRatio: 1, padding: HISTORY_TILE_PADDING },
  tile: {
    flex: 1,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 4,
  },
  selection: { position: 'absolute', right: 4, top: 4, borderRadius: 12 },
});
