import React, {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Image, Pressable, StyleSheet, View, type ViewInstance } from 'react-native';
import { File } from 'expo-file-system';
import { Image as ExpoImage, type ImageRef } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/hooks/useTheme';
import type { GridThumbnails } from './historyGridThumbnails';
import type { HistoryItem } from '@/types/clipboard';

export const HISTORY_TILE_PADDING = 2;

const CROSSFADE = { effect: 'cross-dissolve', duration: 300 } as const;
export interface GridImageFrameProps {
  children: React.ReactNode;
  cellLayout: { readonly value: { size: number } };
}

export const GridThumbnailDisplay = createContext<{
  play: boolean;
  crossfade: boolean;
  Frame: React.ComponentType<GridImageFrameProps>;
  cellLayout: GridImageFrameProps['cellLayout'];
  thumbnails: GridThumbnails;
} | null>(null);

// iOS 的 AnimatedImage 在读取 isAnimated 时会预解码全部帧。
// 已有格式信息时仅排除明确的静态格式，PNG 也可能是 APNG。
function mayAnimate(source: ImageRef) {
  const type = source.mediaType;
  if (!type) {
    return source.isAnimated !== false;
  }
  return type !== 'image/jpeg' && type !== 'image/tiff' && type !== 'application/pdf';
}

/** 位置不变的格子由原生视图交叉淡化两个已经解码的引用。 */
function GridThumbnail({
  play,
  crossfade,
  source,
  label,
  onError,
}: {
  play: boolean;
  crossfade: boolean;
  source: ImageRef;
  label: string;
  onError: () => void;
}) {
  // 新格子没有旧图可淡出。Android 上空视图的淡出动画可能在松手换图后继续把新图变透明。
  const [hasDisplayed, setHasDisplayed] = useState(false);
  const image = useRef<ExpoImage>(null);
  const displayed = useRef<ImageRef | null>(null);
  const active = useRef<ImageRef | null>(null);
  useLayoutEffect(() => {
    const view = image.current;
    const enabled = play && mayAnimate(source);
    active.current = enabled ? source : null;
    if (enabled && displayed.current === source) {
      void view?.startAnimating().catch(() => {});
    }
    return () => {
      active.current = null;
      if (enabled && displayed.current === source) {
        void view?.stopAnimating().catch(() => {});
      }
    };
  }, [play, source]);

  return (
    <ExpoImage
      ref={image}
      accessible={false}
      accessibilityLabel={label}
      style={StyleSheet.absoluteFill}
      source={source}
      contentFit="cover"
      allowDownscaling={false}
      autoplay={false}
      transition={crossfade && hasDisplayed ? CROSSFADE : 0}
      onError={onError}
      onDisplay={() => {
        if (!displayed.current) {
          setHasDisplayed(true);
        }
        displayed.current = source;
        if (active.current === source) {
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
  const { fileUri } = item;
  const pool = fullSize ? undefined : display?.thumbnails;
  // 仅在捏合换列时保留同一格的旧图，预载外的图片到达后再交叉淡化。
  const last = useRef<ImageRef | null | undefined>(undefined);
  const subscribe = useCallback(
    (listener: () => void) => (fileUri && pool ? pool.subscribe(fileUri, listener) : () => {}),
    [fileUri, pool]
  );
  const thumbnail = useSyncExternalStore(subscribe, () => {
    const next = fileUri && pool ? pool.get(fileUri) : undefined;
    return next === undefined && display?.crossfade ? last.current : next;
  });
  useLayoutEffect(() => {
    last.current = thumbnail;
  }, [thumbnail]);
  const failed = item === failedItem || thumbnail === null;
  const label = item.dataName || item.text || t('common.typeImage');
  if (fileUri && !failed) {
    const handleError = () => {
      setFailedItem(item);
      onError?.(item);
    };
    if (display && !fullSize) {
      return thumbnail ? (
        <display.Frame cellLayout={display.cellLayout}>
          <GridThumbnail
            play={display.play}
            crossfade={display.crossfade}
            source={thumbnail}
            label={label}
            onError={handleError}
          />
        </display.Frame>
      ) : null;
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

/** 图片和命中区域分离，换列时保留格子的原生视图。 */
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
