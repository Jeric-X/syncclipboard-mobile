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
import type { GridGif } from './historyGridGifPlayback';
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

export const GridHitThumbnails = createContext<GridThumbnails | null>(null);

export const GridThumbnailDisplay = createContext<{
  play: boolean;
  staticOnly?: boolean;
  crossfade: boolean;
  IconFrame: React.ComponentType<GridIconFrameProps>;
  cellLayout: GridIconFrameProps['cellLayout'];
  thumbnails: GridThumbnails;
} | null>(null);

interface Picture {
  uri: string;
  source: GridThumbnailSource;
}

interface GridPictureProps {
  source: GridThumbnailSource;
  play: boolean;
  label: string;
  onError?: () => void;
}

interface TileSwap extends Picture {
  shown: boolean;
  pendingUri?: string;
  previous?: Picture;
}

// 只有实际换图的格子临时保留旧图。旧图始终不透明，新图覆盖它后再移除，避免两张图同时半透明露出白底。
function GridThumbnail({
  crossfade,
  source,
  uri,
  ...props
}: Omit<GridPictureProps, 'source'> & {
  source?: GridThumbnailSource;
  crossfade: boolean;
  uri: string;
}) {
  const thumbnails = useContext(GridThumbnailDisplay)?.thumbnails;
  const [swap, setSwap] = useState<TileSwap | null>(() =>
    source ? { source, uri, shown: false } : null
  );
  const pending = swap?.pendingUri === uri;
  const blocked = pending || !!swap?.previous;
  useLayoutEffect(() => {
    if (blocked) {
      return thumbnails?.blockPress(uri);
    }
  }, [blocked, thumbnails, uri]);
  const finish = useCallback(() => {
    setSwap((current) =>
      current && current === swap ? { ...current, previous: undefined } : current
    );
  }, [swap]);
  if (!swap) {
    if (source) {
      setSwap({ source, uri, shown: false });
    }
    return null;
  }
  // 吸附可能先于解码结束。只为捏合时开始的换图保留旧帧，普通列表更新不能延用旧内容。
  if (!source && !pending) {
    // 目标尚未就绪时丢弃中间帧，避免继续等待已经过期的原生加载事件。
    const base = swap.previous ? { ...swap.previous, shown: true } : swap;
    setSwap(crossfade && base.shown ? { ...base, pendingUri: uri } : null);
    return null;
  }
  // 松手换清晰度时让当前淡化走完，再在已完全可见的视图上更新引用。
  const sameFile = uri === swap.uri;
  const upgrading = swap.previous && sameFile;
  if (source && source !== swap.source && !upgrading) {
    // 手势换向时始终从最后完整显示的图过渡到最新目标，不排队播放中间图片。
    const base = swap.previous ?? { uri: swap.uri, source: swap.source };
    const returning = uri === base.uri && !!swap.previous;
    const hasBase = swap.shown || !!swap.previous;
    const canFade = (crossfade || pending) && !sameFile && !returning && hasBase;
    setSwap({
      source,
      uri,
      previous: canFade ? base : undefined,
      shown: returning || (sameFile && swap.shown),
    });
  } else if (source && swap.pendingUri) {
    setSwap({ ...swap, pendingUri: undefined });
  }

  return (
    <>
      {swap.previous && (
        <GridPicture
          key={swap.previous.uri}
          label={props.label}
          source={swap.previous.source}
          play={false}
        />
      )}
      <GridPicture
        key={swap.uri}
        {...props}
        onError={() => {
          if (!source) {
            return;
          }
          // 松手后旧尺寸的首帧失败，保留底图并尝试最新尺寸，不能把错误算给新请求。
          if (source !== swap.source) {
            setSwap((current) => (current === swap ? { ...current, source } : current));
            return;
          }
          props.onError?.();
        }}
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

// 等播放器首帧就绪再盖住底图。离屏或加载失败即卸载播放器并归还预算。
function GridGifPlayer({ pool, gif }: { pool: GridThumbnails; gif: GridGif }) {
  const {
    theme: { colors },
  } = useTheme();
  const [playing, setPlaying] = useState<GridGif>();
  const [shown, setShown] = useState<GridGif>();
  const [failed, setFailed] = useState<GridGif>();
  useLayoutEffect(() => {
    if (failed !== gif) {
      return pool.gifs.request(gif, () => setPlaying(gif));
    }
  }, [pool, gif, failed]);
  if (playing !== gif || failed === gif) {
    return null;
  }
  return (
    <ExpoImage
      accessible={false}
      style={[
        StyleSheet.absoluteFill,
        { backgroundColor: colors.imagePlaceholder },
        shown !== gif && styles.measuring,
      ]}
      source={gif.source}
      contentFit="cover"
      cachePolicy="none"
      enforceEarlyResizing
      allowDownscaling={!gif.fitLongEdge}
      autoplay
      transition={0}
      onDisplay={() => setShown(gif)}
      onError={() => {
        pool.markGifFailed(gif);
        setFailed(gif);
      }}
    />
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
}: GridPictureProps & {
  onShown?: () => void;
  fade?: boolean;
  onFadeComplete?: () => void;
}) {
  const {
    theme: { colors },
  } = useTheme();
  // 格子保持挂载。图片按文件复用，同文件升级不重建，快速换向的新前景从全透明开始。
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
  const animation = 'animation' in source ? source.animation : undefined;
  const thumbnails = useContext(GridThumbnailDisplay)?.thumbnails;
  const gif = play && !('animation' in source) ? thumbnails?.gifs.get(source) : undefined;
  const shown = useRef<GridThumbnailSource | undefined>(undefined);
  const keepDisplayedFrame = () => {
    const last = shown.current;
    if (!animation || !last || !('animation' in last)) {
      return false;
    }
    if (last.animation.uri !== animation.uri) {
      return false;
    }
    // Glide 保留了上一帧。失败时不要再发一次旧尺寸的文件请求。
    thumbnails?.markAnimationFailed(source);
    return true;
  };
  const playback = animation?.uri ?? source;
  const displayed = useRef<typeof playback | null>(null);
  const active = useRef<typeof playback | null>(null);
  const animated = 'animation' in source || source.isAnimated !== false;
  const enabled = play && animated;
  useLayoutEffect(() => {
    const view = image.current;
    active.current = enabled ? playback : null;
    if (enabled && displayed.current === playback) {
      void view?.startAnimating().catch(() => {});
    }
    return () => {
      active.current = null;
      if (enabled && displayed.current === playback) {
        void view?.stopAnimating().catch(() => {});
      }
    };
  }, [enabled, playback]);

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
        source={'animation' in source ? source.animation : source}
        cachePolicy="none"
        contentFit="cover"
        // 已按长边解码的动图不能按固定的视图边界再降采样。
        allowDownscaling={'animation' in source && !source.fitLongEdge}
        enforceEarlyResizing={!!animation}
        autoplay={false}
        transition={0}
        onError={() => {
          if (!keepDisplayedFrame()) {
            onError?.();
          }
        }}
        onDisplay={() => {
          shown.current = source;
          onShown?.();
          displayed.current = playback;
          if (active.current === playback) {
            void image.current?.startAnimating().catch(() => {});
          } else if (animated) {
            void image.current?.stopAnimating().catch(() => {});
          }
        }}
      />
      {gif && thumbnails && <GridGifPlayer pool={thumbnails} gif={gif} />}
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
  const [failedAnimation, setFailedAnimation] = useState<GridThumbnailSource>();
  const {
    theme: { colors },
  } = useTheme();
  const { t } = useTranslation();
  const display = useContext(GridThumbnailDisplay);
  const { fileUri } = item;
  const pool = fullSize ? undefined : display?.thumbnails;
  const subscribe = useCallback(
    (listener: () => void) => (fileUri && pool ? pool.subscribe(fileUri, listener) : () => {}),
    [fileUri, pool]
  );
  const thumbnail = useSyncExternalStore(subscribe, () =>
    fileUri && pool ? pool.get(fileUri) : undefined
  );
  // 屏外远行只绑定预解码好的静态图。动图 URI 交给原生视图就会加载，即使已暂停。
  if (display?.staticOnly && thumbnail && 'animation' in thumbnail) {
    return null;
  }
  const playbackFailed = !!thumbnail && thumbnail === failedAnimation;
  const failed = item === failedItem || thumbnail === null || playbackFailed;
  const label = item.dataName || item.text || t('common.typeImage');
  if (fileUri && !failed) {
    const handleError = () => {
      if (thumbnail && 'animation' in thumbnail) {
        // 首帧失败只标记本次请求。数据刷新会生成新的播放参数，即使记录对象未变也可重试。
        pool?.markAnimationFailed(thumbnail);
        setFailedAnimation(thumbnail);
      } else {
        setFailedItem(item);
      }
      onError?.(item);
    };
    if (display && !fullSize) {
      return (
        <GridThumbnail
          play={display.play}
          crossfade={display.crossfade}
          uri={fileUri}
          source={thumbnail ?? undefined}
          label={label}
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
  const thumbnails = useContext(GridHitThumbnails);
  const guard = (action: () => void) => () => {
    if (!thumbnails || thumbnails.canPress(item.fileUri)) {
      action();
    }
  };
  return (
    <View style={styles.cell}>
      <Pressable
        ref={previewRef}
        style={[styles.tile, styles.hit]}
        accessibilityRole="button"
        accessibilityLabel={item.dataName || item.text || t('common.typeImage')}
        accessibilityState={{ selected }}
        onPress={guard(onPress)}
        onLongPress={guard(onLongPress)}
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
