import { Image } from 'react-native';
import { Image as ExpoImage, type ImageRef } from 'expo-image';
import type { HistoryItem } from '@/types/clipboard';

// 同时限制超长截图的纹理边长和单张位图的像素预算（RGBA 约 8 MiB）。
const MAX_THUMBNAIL_EDGE = 4096;
const MAX_THUMBNAIL_PIXELS = 2 * 1024 * 1024;
// 在单图上限内，长宽比不超过 10:1 时按铺满格子所需的短边解码。
const FULL_DETAIL_ASPECT_RATIO = 10;

// 静态预载窗口平分约 64 MiB 的 RGBA 预算，可见项仍按格子清晰度独立计算。
const PRELOAD_PIXELS = 16 * 1024 * 1024;
const MAX_CONCURRENT_LOADS = 6;

type ImageSize = { width: number; height: number } | null;

// Glide 的 GIF 采样倍率向下取整到 2 的幂。先确定满足边长和像素上限的最小倍率，
// 再按短边给独立播放器指定尺寸，避免大图在放大到单列时退回原图解码。
function animationSampleEdge(pixels: number, size: ImageSize, gif: boolean) {
  let edge = Math.min(pixels, Math.floor(Math.sqrt(MAX_THUMBNAIL_PIXELS)));
  if (size && size.width > 0 && size.height > 0) {
    const long = Math.max(size.width, size.height);
    const short = Math.min(size.width, size.height);
    const budget = Math.min(MAX_THUMBNAIL_PIXELS, FULL_DETAIL_ASPECT_RATIO * pixels ** 2);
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
  fitLongEdge: boolean,
  attempt = 0
) {
  const edge = fitLongEdge
    ? thumbnailEdge(size, pixels, MAX_THUMBNAIL_PIXELS)
    : animationSampleEdge(pixels, size, /\.gif$/i.test(uri));
  const retry = attempt ? { cacheKey: uri + '#' + attempt } : {};
  return {
    animation: { uri, width: edge, height: edge, scale: 1, ...retry },
    size,
    fitLongEdge,
    attempt,
  };
}

function thumbnailEdge(size: ImageSize, pixels: number, limit: number) {
  // cover 按短边计算所需像素，长图不能按最长边缩到格宽。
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
  replacement?: { source: GridThumbnailSource; edge: number };
}

/** 按文件持有解码结果，格子换行换列时只交换引用，加载不依赖格子位置。 */
export class GridThumbnails {
  private entries = new Map<string, Thumbnail>();
  private visible = new Set<HistoryItem['fileUri']>();
  private frozen = false;
  private queue = new Set<string>();
  private active = 0;
  private preloadLimit = MAX_THUMBNAIL_PIXELS;
  private listeners = new Map<string, Set<() => void>>();

  // 残列和主列可能同时显示同一文件，等两个格子都完成换图再允许点按。
  private swapping = new Map<string, number>();

  blockPress(uri: string) {
    this.swapping.set(uri, (this.swapping.get(uri) ?? 0) + 1);
    return () => {
      const left = (this.swapping.get(uri) ?? 1) - 1;
      if (left) {
        this.swapping.set(uri, left);
      } else {
        this.swapping.delete(uri);
      }
    };
  }

  canPress(uri: HistoryItem['fileUri']) {
    return !uri || !this.swapping.has(uri);
  }

  subscribe(uri: string, listener: () => void) {
    const listeners = this.listeners.get(uri) ?? new Set<() => void>();
    listeners.add(listener);
    this.listeners.set(uri, listeners);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) {
        this.listeners.delete(uri);
      }
    };
  }

  get(uri: string) {
    return this.entries.get(uri)?.image;
  }

  // 防抖期间仅保留已加载的旧图，失败或仍在排队的格子直接跟随新目标。
  canHold(uri: HistoryItem['fileUri']) {
    const entry = uri ? this.entries.get(uri) : undefined;
    return !!entry?.image && !entry.failed;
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

  clear() {
    this.entries.clear();
    this.queue.clear();
    this.visible.clear();
  }

  setWindow(visible: Set<HistoryItem['fileUri']>, frozen: boolean) {
    this.visible = visible;
    this.frozen = frozen;
    this.publishReplacements();
  }

  forgetFailures() {
    for (const [uri, entry] of this.entries) {
      if (!entry.failed) {
        continue;
      }
      if (entry.image) {
        // 升级清晰度失败时保留旧图，让下一次请求重新尝试目标尺寸。
        entry.pixels = 0;
        entry.failed = false;
      } else {
        this.entries.delete(uri);
      }
    }
  }

  trim(data: readonly HistoryItem[], start: number, end: number) {
    const keep = new Set(data.slice(start, end).map((item) => item.fileUri));
    // 按整组分配，滚动一行时不因窗口长度微调而重算全部图片。
    const group = Math.max(8, 2 ** Math.ceil(Math.log2(keep.size)));
    this.preloadLimit = Math.floor(PRELOAD_PIXELS / group);
    for (const uri of this.entries.keys()) {
      if (!keep.has(uri)) {
        this.queue.delete(uri);
        this.entries.delete(uri);
      }
    }
  }

  preload(uri: HistoryItem['fileUri'], pixels: number, adjacent = false) {
    if (!uri || this.visible.has(uri)) {
      return;
    }
    // 刚离开可见区域的一行仍挂载，保留已有清晰度以便立即反向滚动。
    if (adjacent && this.entries.get(uri)?.pixels === pixels) {
      return;
    }
    this.ensure(uri, pixels, false, this.preloadLimit);
  }

  ensure(
    uri: HistoryItem['fileUri'],
    pixels: number,
    frozen = false,
    // 捏合后剩下一指仍可连续滚动。补图沿用预载预算，全部抬指再升级可见项。
    limit = frozen ? this.preloadLimit : MAX_THUMBNAIL_PIXELS
  ) {
    if (!uri) {
      return;
    }
    const previous = this.entries.get(uri);
    const sameRequest = previous?.pixels === pixels && previous.limit === limit;
    if (previous && (frozen || previous.failed || sameRequest)) {
      return;
    }
    if (previous?.loading) {
      // 排队和读取尺寸时直接调整目标。已有底图时才允许新尺寸取代在途解码。
      const request = previous.request;
      if (
        !request ||
        !previous.image ||
        request.edge === thumbnailEdge(request.size, pixels, limit)
      ) {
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

  // 屏内优先。滚动时已经移出预载范围的排队项会在 trim 中直接移除。
  private drain() {
    while (this.active < MAX_CONCURRENT_LOADS && this.queue.size) {
      let uri = this.queue.values().next().value;
      // 先填空白格，再升级已有图，最后才处理屏外预载。
      let upgrade: string | undefined;
      for (const visible of this.visible) {
        if (!visible || !this.queue.has(visible)) {
          continue;
        }
        if (!this.entries.get(visible)?.image) {
          uri = visible;
          upgrade = undefined;
          break;
        }
        upgrade ??= visible;
      }
      uri = upgrade ?? uri;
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
    if (entry.image && edge === entry.decodedEdge) {
      entry.loading = false;
      this.publishReplacements();
      return;
    }
    entry.request = { size, edge };
    const image = await ExpoImage.loadAsync(uri, { maxWidth: edge, maxHeight: edge }).catch(
      () => null
    );
    if (this.entries.get(uri) !== entry) {
      image?.release();
      return;
    }
    // 复用动图 Drawable 时首帧可能已被播放器释放，Glide 再次绑定会在 prepareToDraw 失败。
    // iOS 通过帧数识别 APNG 和动态 WebP，不在预载池持有完整动画文件。
    const animated = image && (image.mediaType === 'image/gif' || image.isAnimated);
    // 系统无法读取尺寸时，已受限的原生首帧仍提供一组安全的播放尺寸。
    const source = animated
      ? animationSource(
          uri,
          entry.pixels,
          size ?? { width: image.width, height: image.height },
          !!image.mediaType
        )
      : image;
    if (animated) {
      image.release();
    }
    entry.request = undefined;
    // 首图解码期间目标边长变了。成功就先显示，失败也不阻止新尺寸的请求。
    const targetEdge = thumbnailEdge(size, entry.pixels, entry.limit);
    if (!animated && edge !== targetEdge) {
      // 离屏后若已降至预载预算，不能把尚未显示过的高清图挂到屏外格子。
      if (edge > targetEdge && !this.visible.has(uri)) {
        image?.release();
      } else if (image) {
        entry.decodedEdge = edge;
        entry.image = image;
        this.notify(uri);
      }
      this.queue.add(uri);
      return;
    }
    entry.loading = false;
    entry.failed = !image;
    if (entry.image && (this.frozen || this.visible.has(uri) || !source)) {
      entry.replacement = source ? { source, edge } : undefined;
      this.publishReplacements();
      return;
    }
    // 首次加载与屏外替换就绪即提交。
    entry.decodedEdge = edge;
    entry.image = source;
    this.notify(uri);
  }

  // 同一批屏内图片换清晰度时只提交一次。手势重入时继续使用起手的引用。
  private publishReplacements() {
    if (this.frozen) {
      return;
    }
    let waiting = false;
    for (const uri of this.visible) {
      const entry = uri && this.entries.get(uri);
      if (entry && entry.image && entry.loading) {
        waiting = true;
        break;
      }
    }
    const changed = [];
    for (const [uri, entry] of this.entries) {
      // 屏外降级就绪就释放旧引用，不等待可见项加载完毕。
      if (waiting && this.visible.has(uri)) {
        continue;
      }
      if (entry.replacement) {
        entry.image = entry.replacement.source;
        entry.decodedEdge = entry.replacement.edge;
        entry.replacement = undefined;
        changed.push(uri);
      }
    }
    for (const uri of changed) {
      this.notify(uri);
    }
  }

  private notify(uri: string) {
    for (const listener of this.listeners.get(uri) ?? []) {
      listener();
    }
  }
}
