import React, {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Animated, Image, Pressable, StyleSheet, View, type ViewInstance } from 'react-native';
import { File } from 'expo-file-system';
import { Image as ExpoImage } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/hooks/useTheme';
import type { GridThumbnails, GridThumbnailSource } from './historyGridThumbnails';
import type { HistoryItem } from '@/types/clipboard';

export const HISTORY_TILE_PADDING = 2;
export const HISTORY_TILE_RADIUS = 4;

const CROSSFADE_MS = 300;

export interface GridIconFrameProps {
  children: React.ReactNode;
  corner?: boolean;
  cellLayout: { readonly value: { scale: number } };
}

export const GridThumbnailDisplay = createContext<{
  play: boolean;
  crossfade: boolean;
  IconFrame: React.ComponentType<GridIconFrameProps>;
  cellLayout: GridIconFrameProps['cellLayout'];
  thumbnails: GridThumbnails;
} | null>(null);

// iOS 的 AnimatedImage 在读取 isAnimated 时会预解码全部帧。
// 已有格式信息时仅排除明确的静态格式，PNG 也可能是 APNG。
function mayAnimate(source: GridThumbnailSource) {
  if (typeof source === 'string') {
    return true;
  }
  const type = source.mediaType;
  if (!type) {
    return source.isAnimated !== false;
  }
  return type !== 'image/jpeg' && type !== 'image/tiff' && type !== 'application/pdf';
}

interface Picture {
  source: GridThumbnailSource;
  slot: number;
}

interface GridPictureProps {
  source: GridThumbnailSource;
  play: boolean;
  label: string;
  onError?: () => void;
}

interface TileSwap extends Picture {
  uri: string;
  shown: boolean;
  previous?: Picture;
}

// 只有实际换图的格子临时保留旧图。旧图始终不透明，新图覆盖它后再移除，避免两张图同时半透明露出白底。
function GridThumbnail({
  crossfade,
  source,
  uri,
  ...props
}: GridPictureProps & { crossfade: boolean; uri: string }) {
  const [swap, setSwap] = useState<TileSwap>({ source, uri, slot: 0, shown: false });
  // 松手换清晰度时让当前淡化走完，再在已完全可见的视图上更新引用。
  const sameFile = uri === swap.uri;
  const upgrading = swap.previous && sameFile;
  if (source !== swap.source && !upgrading) {
    // 手势换向时始终从最后完整显示的图过渡到最新目标，不排队播放中间图片。
    const base = swap.previous ?? { source: swap.source, slot: swap.slot };
    const returning = source === base.source;
    const hasBase = swap.shown || !!swap.previous;
    const canFade = crossfade && !sameFile && !returning && hasBase;
    setSwap({
      source,
      uri,
      slot: canFade ? 1 - base.slot : base.slot,
      previous: canFade ? base : undefined,
      shown: returning || (sameFile && swap.shown),
    });
  }

  const finish = useCallback(() => {
    setSwap((current) => (current === swap ? { ...current, previous: undefined } : current));
  }, [swap]);
  return (
    <>
      {swap.previous && (
        <GridPicture
          key={swap.previous.slot}
          label={props.label}
          source={swap.previous.source}
          play={false}
        />
      )}
      <GridPicture
        key={swap.slot}
        {...props}
        source={swap.source}
        onShown={() => {
          if (!swap.shown) {
            setSwap((current) => (current === swap ? { ...current, shown: true } : current));
          }
        }}
        fade={!!swap.previous}
        onFadeComplete={swap.previous && swap.shown ? finish : undefined}
      />
    </>
  );
}

function GridPicture({
  source,
  play,
  label,
  onError,
  onShown,
  fade = false,
  onFadeComplete,
}: GridPictureProps & { onShown?: () => void; fade?: boolean; onFadeComplete?: () => void }) {
  const {
    theme: { colors },
  } = useTheme();
  const [opacity] = useState(() => new Animated.Value(fade ? 0 : 1));
  useLayoutEffect(() => {
    if (!onFadeComplete) {
      return;
    }
    const animation = Animated.timing(opacity, {
      toValue: 1,
      duration: CROSSFADE_MS,
      useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (finished) {
        onFadeComplete();
      }
    });
    return () => animation.stop();
  }, [opacity, onFadeComplete]);
  const image = useRef<ExpoImage>(null);
  const displayed = useRef<GridThumbnailSource | null>(null);
  const active = useRef<GridThumbnailSource | null>(null);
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
    // 透明图片的底色和图像作为整体淡入，避免两者分别叠加透明度。
    <Animated.View
      needsOffscreenAlphaCompositing={fade}
      style={[StyleSheet.absoluteFill, { opacity }]}
    >
      <ExpoImage
        ref={image}
        accessible={false}
        accessibilityLabel={label}
        // 普通显示由格子提供底色。仅在淡入期间覆盖旧图，避免透明区域透出旧内容。
        style={[StyleSheet.absoluteFill, fade && { backgroundColor: colors.imagePlaceholder }]}
        source={source}
        contentFit="cover"
        allowDownscaling={typeof source === 'string'}
        autoplay={false}
        transition={0}
        onError={onError}
        onDisplay={() => {
          onShown?.();
          displayed.current = source;
          if (active.current === source) {
            void image.current?.startAnimating().catch(() => {});
          }
        }}
      />
    </Animated.View>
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
  const last = useRef<GridThumbnailSource | null | undefined>(undefined);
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
        <GridThumbnail
          play={display.play}
          crossfade={display.crossfade}
          uri={fileUri}
          source={thumbnail}
          label={label}
          onError={handleError}
        />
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
  const icon = (
    <Ionicons
      name="image-outline"
      size={fullSize ? 40 : 24}
      color={fullSize ? colors.textTertiary : colors.textSecondary}
    />
  );
  return display && !fullSize ? (
    <display.IconFrame cellLayout={display.cellLayout}>{icon}</display.IconFrame>
  ) : (
    icon
  );
}

interface TileProps {
  item: HistoryItem;
  selecting: boolean;
  selected: boolean;
}

/** 图片和命中区域分离，换列时保留格子的原生视图。 */
export function HistoryImageTile({ item, selecting, selected }: TileProps) {
  const display = useContext(GridThumbnailDisplay);
  const {
    theme: { colors },
  } = useTheme();
  return (
    <View style={[styles.tile, { backgroundColor: colors.imagePlaceholder }]}>
      <HistoryImage item={item} />
      {selecting && display && (
        <display.IconFrame corner cellLayout={display.cellLayout}>
          <View style={[styles.selection, { backgroundColor: colors.surface }]}>
            <Ionicons
              name={selected ? 'checkmark-circle' : 'ellipse-outline'}
              size={22}
              color={selected ? colors.primary : colors.textSecondary}
            />
          </View>
        </display.IconFrame>
      )}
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
        style={[styles.tile, styles.hit]}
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
    alignItems: 'center',
    justifyContent: 'center',
  },
  hit: { overflow: 'hidden', borderRadius: HISTORY_TILE_RADIUS },
  selection: { borderRadius: 12 },
});
