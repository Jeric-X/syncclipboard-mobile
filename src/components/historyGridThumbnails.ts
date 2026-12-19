import { Image, Platform } from 'react-native';
import { Image as ExpoImage, type ImageRef } from 'expo-image';
import { GIF_FILE_LIMIT, GridGifPlayback, type GridGif } from './historyGridGifPlayback';
import type { HistoryItem } from '@/types/clipboard';

const MAX_THUMBNAIL_EDGE = 4096;
// 按格子等比缩放、居中裁切前，每张缩略图按 RGBA 每像素 4 字节预算 50 MiB。
const MAX_THUMBNAIL_PIXELS = (50 * 1024 * 1024) / 4;
// 在单图上限内，长宽比不超过 10:1 时按铺满格子所需的短边解码。
const FULL_DETAIL_ASPECT_RATIO = 10;

// 静态预载窗口平分约 64 MiB 的 RGBA 预算，可见项仍按格子清晰度独立计算。
const PRELOAD_PIXELS = 16 * 1024 * 1024;
const MIN_PRELOAD_GROUP = 8;
const MAX_CONCURRENT_LOADS = 6;

type ImageSize = { width: number; height: number } | null;

// Glide 的 GIF 采样倍率向下取整到 2 的幂。先确定满足边长和像素上限的最小倍率，
// 再按短边给独立播放器指定尺寸，避免大图在放大到单列时退回原图解码。
function animationSampleEdge(pixels: number, size: ImageSize, limit: number, gif: boolean) {
  let edge = Math.min(pixels, Math.floor(Math.sqrt(limit)));
  if (size && size.width > 0 && size.height > 0) {
    const long = Math.max(size.width, size.height);
    const short = Math.min(size.width, size.height);
    const budget = Math.min(limit, FULL_DETAIL_ASPECT_RATIO * pixels ** 2);
    const ratio = Math.max(long / MAX_THUMBNAIL_EDGE, Math.sqrt((long * short) / budget));
    const sample = Math.max(1, 2 ** Math.ceil(Math.log2(ratio)));
    edge = Math.max(1, Math.min(edge, Math.floor(short / sample)));
    // GIF 在同一采样倍率内共用请求，避免换列时无意义地从首帧重播。
    if (gif) {
      const level = 2 ** Math.floor(Math.log2(short / edge));
      edge = Math.max(1, Math.floor(short / level));
    }
  }
  return edge;
}

// SDWebImage 用外接尺寸限制长边，Glide 则从短边决定 GIF 的采样倍率。
function animationSource(
  uri: string,
  pixels: number,
  size: ImageSize,
  limit: number,
  fitLongEdge: boolean,
  attempt = 0
) {
  const edge = fitLongEdge
    ? thumbnailEdge(size, pixels, limit)
    : animationSampleEdge(pixels, size, limit, /\.gif$/i.test(uri));
  const retry = attempt ? { cacheKey: uri + '#' + attempt } : {};
  return {
    animation: { uri, width: edge, height: edge, scale: 1, ...retry },
    size,
    fitLongEdge,
    attempt,
  };
}

/** 按铺满格子需要的短边计算缩略图解码上限，兼顾极长图和位图内存预算。 */
export function thumbnailEdge(size: ImageSize, pixels: number, limit = MAX_THUMBNAIL_PIXELS) {
  let edge = Math.min(pixels, Math.floor(Math.sqrt(limit)));
  if (size && size.width > 0 && size.height > 0) {
    const long = Math.max(size.width, size.height);
    const ratio = long / Math.min(size.width, size.height);
    const budget = Math.min(limit, FULL_DETAIL_ASPECT_RATIO * pixels ** 2);
    edge = Math.min(
      long,
      MAX_THUMBNAIL_EDGE,
      Math.ceil(edge * ratio),
      Math.floor(Math.sqrt(budget * ratio))
    );
  }
  return edge;
}

export type GridThumbnailSource = ImageRef | ReturnType<typeof animationSource>;

interface Thumbnail {
  pixels: number;
  limit: number;
  decodedEdge?: number;
  request?: { size: ImageSize; edge: number };
  size?: Promise<ImageSize>;
  image?: GridThumbnailSource | null;
  loading: boolean;
  failed?: boolean;
}

/** 按文件持有解码结果，格子换行换列时只交换引用，加载不依赖格子位置。 */
export class GridThumbnails {
  readonly gifs = new GridGifPlayback();
  // 超出播放预算的 GIF 没有播放器，也需要记住已经评估过的采样尺寸。
  private readonly gifEdges = new WeakMap<ImageRef, number>();
  private entries = new Map<string, Thumbnail>();
  private queue = new Set<string>();
  private active = 0;
  private listeners = new Map<string, Set<() => void>>();

  // FlashList 回收格子时移除排队任务和解码引用，迟到的加载结果由 load 释放。
  subscribe(uri: string, listener: () => void) {
    const listeners = this.listeners.get(uri) ?? new Set<() => void>();
    listeners.add(listener);
    this.listeners.set(uri, listeners);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) {
        this.listeners.delete(uri);
        this.queue.delete(uri);
        this.entries.delete(uri);
      }
    };
  }

  get(uri: string) {
    return this.entries.get(uri)?.image;
  }

  // 播放器在新尺寸解码完成前一直保留旧帧。忽略已经过期的失败通知。
  markAnimationFailed(failed: GridThumbnailSource) {
    if ('animation' in failed) {
      const entry = this.entries.get(failed.animation.uri);
      if (entry?.image === failed) {
        entry.failed = true;
      }
    }
  }

  markGifFailed(gif: GridGif) {
    const entry = this.entries.get(gif.source.uri);
    const poster = entry?.image;
    if (!poster || 'animation' in poster) {
      return;
    }
    if (this.gifs.get(poster) === gif) {
      this.gifs.disable(poster);
      entry.failed = true;
    }
  }

  retryFailures() {
    for (const [uri, entry] of this.entries) {
      if (!entry.failed) {
        continue;
      }
      const { pixels, limit } = entry;
      if (entry.image) {
        // 升级清晰度失败时保留旧图，让下一次请求重新尝试目标尺寸。
        if (!('animation' in entry.image)) {
          entry.size = undefined;
          entry.decodedEdge = undefined;
        }
        entry.pixels = 0;
        entry.failed = false;
      } else {
        this.entries.delete(uri);
      }
      this.ensure(uri, pixels, limit);
    }
  }

  preload(uri: HistoryItem['fileUri'], pixels: number) {
    const group = Math.max(MIN_PRELOAD_GROUP, 2 ** Math.ceil(Math.log2(this.listeners.size)));
    this.ensure(uri, pixels, Math.floor(PRELOAD_PIXELS / group));
  }

  ensure(uri: HistoryItem['fileUri'], pixels: number, limit = MAX_THUMBNAIL_PIXELS) {
    if (!uri) {
      return;
    }
    const previous = this.entries.get(uri);
    const sameRequest = previous?.pixels === pixels && previous.limit === limit;
    if (previous && (previous.failed || sameRequest)) {
      return;
    }
    if (previous?.loading) {
      // 排队或读取尺寸时可直接调整目标。已开始解码时，只有实际边长变化才重发请求。
      const request = previous.request;
      if (!request || request.edge === thumbnailEdge(request.size, pixels, limit)) {
        previous.pixels = pixels;
        previous.limit = limit;
        return;
      }
    }
    if (previous?.image && 'animation' in previous.image) {
      // 仅更新独立播放器的目标尺寸，无需再次探测动图。
      const attempt = previous.image.attempt + (previous.pixels === 0 ? 1 : 0);
      previous.pixels = pixels;
      previous.limit = limit;
      const next = animationSource(
        uri,
        pixels,
        previous.image.size,
        limit,
        previous.image.fitLongEdge,
        attempt
      );
      if (
        next.animation.width === previous.image.animation.width &&
        attempt === previous.image.attempt
      ) {
        return;
      }
      previous.failed = false;
      previous.image = next;
      this.notify(uri);
      return;
    }
    const entry = {
      pixels,
      limit,
      decodedEdge: previous?.decodedEdge,
      size: previous?.size,
      image: previous?.image,
      loading: true,
    };
    this.entries.set(uri, entry);
    this.queue.add(uri);
    this.drain();
  }

  // 屏内优先。回收时取消对应的排队项。
  private drain() {
    while (this.active < MAX_CONCURRENT_LOADS && this.queue.size) {
      let uri = this.queue.values().next().value;
      for (const pending of this.queue) {
        if (this.entries.get(pending)?.limit === MAX_THUMBNAIL_PIXELS) {
          uri = pending;
          break;
        }
      }
      if (!uri) {
        break;
      }
      this.queue.delete(uri);
      const entry = this.entries.get(uri);
      if (!entry) {
        continue;
      }
      this.active++;
      void this.load(uri, entry).finally(() => {
        this.active--;
        this.drain();
      });
    }
  }

  private async load(uri: string, entry: Thumbnail) {
    entry.size ??= Image.getSize(uri).catch(() => null);
    const size = await entry.size;
    if (this.entries.get(uri) !== entry) {
      return;
    }
    const edge = thumbnailEdge(size, entry.pixels, entry.limit);
    const reusable = entry.decodedEdge && entry.image;
    const previous = reusable && !('animation' in reusable) ? reusable : undefined;
    const fitLongEdge = Platform.OS === 'ios';
    // 加载首帧期间可能从预载转为可见，按最新预算确定播放采样。
    const playbackEdge = () =>
      fitLongEdge ? edge : animationSampleEdge(entry.pixels, size, entry.limit, true);
    if (entry.image && edge === entry.decodedEdge) {
      // 首帧尺寸相同时，Glide 的播放采样级别仍可能改变。
      const previousEdge = previous && this.gifEdges.get(previous);
      if (previousEdge === undefined || previousEdge === playbackEdge()) {
        entry.loading = false;
        return;
      }
    }
    entry.request = { size, edge };
    const options = {
      maxWidth: edge,
      maxHeight: edge,
      gifPlaybackFileLimit: GIF_FILE_LIMIT,
      ...(previous?.mediaType === 'image/gif' && { reuseGifMetadata: true }),
    };
    const image = await ExpoImage.loadAsync(uri, options).catch(() => null);
    if (this.entries.get(uri) !== entry) {
      image?.release();
      return;
    }
    // GIF 首帧作为普通位图参与预载和换列。只有可见视图取得播放预算后才绑定动图 URI。
    const poster = image?.mediaType === 'image/gif' && image.isAnimated === false;
    // 旧播放器可能在等待首帧时失败。保留新首帧，刷新后再申请播放。
    let probeFailed = poster && (!size || !!entry.failed);
    if (poster && size && !probeFailed) {
      const target = playbackEdge();
      probeFailed = !this.gifs.prepare(
        image,
        { uri, width: target, height: target, scale: 1, gridGif: true },
        size,
        fitLongEdge,
        previous && this.gifs.get(previous)
      );
      if (!probeFailed) {
        this.gifEdges.set(image, target);
      }
    }
    // 复用动图 Drawable 时首帧可能已被播放器释放，Glide 再次绑定会在 prepareToDraw 失败。
    // iOS 通过帧数识别 APNG 和动态 WebP，不在预载池持有完整动画文件。
    const animated = image && !poster && (image.mediaType === 'image/gif' || image.isAnimated);
    // 系统无法读取尺寸时，已受限的原生首帧仍提供一组安全的播放尺寸。
    const source = animated
      ? animationSource(
          uri,
          entry.pixels,
          size ?? { width: image.width, height: image.height },
          entry.limit,
          !!image.mediaType
        )
      : image;
    if (animated) {
      image.release();
    }
    entry.loading = false;
    entry.request = undefined;
    entry.failed = !image || probeFailed;
    // 升级分辨率失败时保留旧图，双列和三列切换期间不显示空白帧。
    if (entry.image && !source) {
      return;
    }
    entry.decodedEdge = edge;
    entry.image = source;
    this.notify(uri);
  }

  private notify(uri: string) {
    for (const listener of this.listeners.get(uri) ?? []) {
      listener();
    }
  }
}
