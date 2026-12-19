import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Image, PixelRatio, Platform, StyleSheet, View } from 'react-native';
import type { SharedValue } from 'react-native-reanimated';
import { File } from 'expo-file-system';
import { Image as ExpoImage } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/hooks/useTheme';
import type { GridGif } from './historyGridGifPlayback';
import { GridThumbnails, type GridThumbnailSource } from './historyGridThumbnails';
import type { HistoryItem } from '@/types/clipboard';

export const AlbumDisplay = createContext<{
  thumbnails: GridThumbnails;
  visible: boolean;
  imageHeight?: SharedValue<number>;
}>({ thumbnails: new GridThumbnails(), visible: true });

/** 两种图片布局共用首帧池。只为进入视口的图片申请动图播放预算。 */
export function AlbumThumbnail({
  uri,
  play,
  onError,
}: {
  uri: string;
  play: boolean;
  onError: () => void;
}) {
  const { thumbnails, visible, imageHeight } = useContext(AlbumDisplay);
  const [pixels, setPixels] = useState(0);
  const subscribe = useCallback(
    (notify: () => void) => thumbnails.subscribe(uri, notify),
    [thumbnails, uri]
  );
  const source = useSyncExternalStore(subscribe, () => thumbnails.get(uri));
  useLayoutEffect(() => {
    if (pixels > 0) {
      if (visible) {
        thumbnails.ensure(uri, pixels);
      } else {
        thumbnails.preload(uri, pixels);
      }
    }
  }, [pixels, thumbnails, uri, visible]);
  useEffect(() => {
    if (source === null) {
      onError();
    }
  }, [source, onError]);
  return (
    <View
      style={StyleSheet.absoluteFill}
      onLayout={({ nativeEvent: { layout } }) => {
        if (imageHeight) {
          imageHeight.value = layout.height;
        }
        const width = PixelRatio.getPixelSizeForLayoutSize(layout.width);
        setPixels(Math.ceil(width / 4) * 4);
      }}
    >
      {source && <GridPicture source={source} play={visible && play} onError={onError} />}
    </View>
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

/** 同一格子换清晰度时保持原生视图挂载，动图随可见性显式启停。 */
function GridPicture({
  source,
  play,
  onError,
}: {
  source: GridThumbnailSource;
  play: boolean;
  onError: () => void;
}) {
  const image = useRef<ExpoImage>(null);
  const animation = 'animation' in source ? source.animation : undefined;
  const { thumbnails } = useContext(AlbumDisplay);
  const gif = play && !('animation' in source) ? thumbnails.gifs.get(source) : undefined;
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
    thumbnails.markAnimationFailed(source);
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
    <>
      <ExpoImage
        ref={image}
        accessible={false}
        style={StyleSheet.absoluteFill}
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
            onError();
          }
        }}
        onDisplay={() => {
          shown.current = source;
          displayed.current = playback;
          if (active.current === playback) {
            void image.current?.startAnimating().catch(() => {});
          } else if (animated) {
            void image.current?.stopAnimating().catch(() => {});
          }
        }}
      />
      {gif && <GridGifPlayer pool={thumbnails} gif={gif} />}
    </>
  );
}

/** 仅在预览解码失败时检查附件，保留本地文件的分享和传输操作。 */
export function hasImageAttachment(item: HistoryItem): boolean {
  if (!item.fileUri) {
    return false;
  }
  return new File(item.fileUri).exists;
}

/** 全屏预览使用原始附件，独立于缩略图解码预算。 */
export function HistoryImage({
  item,
  decodeSize,
  measureBeforeDisplay,
  onError,
}: {
  item: HistoryItem;
  decodeSize?: 'original' | number;
  measureBeforeDisplay?: (size: { width: number; height: number }) => void;
  onError?: (item: HistoryItem) => void;
}) {
  const [failedItem, setFailedItem] = useState<HistoryItem>();
  const {
    theme: { colors },
  } = useTheme();
  const { t } = useTranslation();
  if (!item.fileUri || item === failedItem) {
    return <Ionicons name="image-outline" size={40} color={colors.textTertiary} />;
  }
  const accessibilityLabel = item.dataName || item.text || t('common.typeImage');
  const handleError = () => {
    setFailedItem(item);
    onError?.(item);
  };
  // iOS 的 RN Image 按 EXIF 旋转前的宽高计算覆盖比例。超限图片直接限定解码长边。
  if (Platform.OS === 'ios' && typeof decodeSize === 'number') {
    return (
      <ExpoImage
        key={item.fileUri}
        accessible
        accessibilityLabel={accessibilityLabel}
        style={StyleSheet.absoluteFill}
        source={{ uri: item.fileUri, width: decodeSize, height: decodeSize }}
        contentFit="contain"
        enforceEarlyResizing
        cachePolicy="none"
        onError={handleError}
      />
    );
  }
  return (
    <Image
      key={item.fileUri}
      accessible
      accessibilityLabel={accessibilityLabel}
      style={[StyleSheet.absoluteFill, measureBeforeDisplay && styles.measuring]}
      source={{ uri: item.fileUri }}
      onLoad={
        measureBeforeDisplay &&
        (({ nativeEvent: { source } }) =>
          measureBeforeDisplay({ width: source.width, height: source.height }))
      }
      resizeMethod={decodeSize === 'original' ? 'none' : 'resize'}
      resizeMode="contain"
      onError={handleError}
    />
  );
}
const styles = StyleSheet.create({ measuring: { opacity: 0 } });
