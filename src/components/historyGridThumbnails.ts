import { Image } from 'react-native';
import { Image as ExpoImage, type ImageRef } from 'expo-image';
import type { HistoryItem } from '@/types/clipboard';

// 同时限制超长截图的纹理边长和单张位图的像素预算（RGBA 约 8 MiB）。
const MAX_THUMBNAIL_EDGE = 4096;
const MAX_THUMBNAIL_PIXELS = 2 * 1024 * 1024;

const MAX_CONCURRENT_LOADS = 6;

// 动图由每个显示视图独立管理帧和播放状态，静态缩略图可以直接复用解码引用。
export type GridThumbnailSource = ImageRef | string;

interface Thumbnail {
  pixels: number;
  size?: Promise<{ width: number; height: number } | null>;
  image?: GridThumbnailSource | null;
  loading: boolean;
  failed?: boolean;
  replacement?: GridThumbnailSource;
}

/** 按文件持有解码结果，格子换行换列时只交换引用，加载不依赖格子位置。 */
export class GridThumbnails {
  private entries = new Map<string, Thumbnail>();
  private visible = new Set<HistoryItem['fileUri']>();
  private frozen = false;
  private queue = new Set<string>();
  private active = 0;
  private listeners = new Map<string, Set<() => void>>();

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

  clear() {
    this.entries.clear();
    this.queue.clear();
    this.visible.clear();
  }

  setWindow(data: readonly HistoryItem[], start: number, end: number, frozen: boolean) {
    this.visible = new Set(data.slice(start, end).map((item) => item.fileUri));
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
    for (const uri of this.entries.keys()) {
      if (!keep.has(uri)) {
        this.queue.delete(uri);
        this.entries.delete(uri);
      }
    }
  }

  ensure(uri: HistoryItem['fileUri'], pixels: number, frozen = false) {
    if (!uri) {
      return;
    }
    const previous = this.entries.get(uri);
    if (previous && (frozen || previous.pixels === pixels || typeof previous.image === 'string')) {
      return;
    }
    const entry = {
      pixels,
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
      for (const visible of this.visible) {
        if (visible && this.queue.has(visible)) {
          uri = visible;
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
    // cover 按短边计算所需像素，长图不能按最长边缩到格宽。
    let edge = Math.min(entry.pixels, Math.floor(Math.sqrt(MAX_THUMBNAIL_PIXELS)));
    if (size && size.width > 0 && size.height > 0) {
      const long = Math.max(size.width, size.height);
      const ratio = long / Math.min(size.width, size.height);
      const budget = Math.min(MAX_THUMBNAIL_PIXELS, 6 * entry.pixels ** 2);
      edge = Math.min(
        long,
        MAX_THUMBNAIL_EDGE,
        Math.ceil(edge * ratio),
        Math.floor(Math.sqrt(budget * ratio))
      );
    }
    const image = await ExpoImage.loadAsync(uri, { maxWidth: edge, maxHeight: edge }).catch(
      () => null
    );
    if (this.entries.get(uri) !== entry) {
      image?.release();
      return;
    }
    // 复用动图 Drawable 时首帧可能已被播放器释放，Glide 再次绑定会在 prepareToDraw 失败。
    // 有 mediaType 时避免访问可能触发整段动图解码的 isAnimated。
    const animated = image && !image.mediaType && image.isAnimated;
    const source = animated ? uri : image;
    if (animated) {
      image.release();
    }
    entry.loading = false;
    entry.failed = !image;
    if (entry.image) {
      entry.replacement = source ?? undefined;
      this.publishReplacements();
      return;
    }
    // 没有旧图的格子就绪即显示，不被其他图片阻塞。
    entry.image = source;
    this.notify(uri);
  }

  // 同一批屏内图片换清晰度时只提交一次。手势重入时继续使用起手的引用。
  private publishReplacements() {
    if (this.frozen) {
      return;
    }
    for (const uri of this.visible) {
      const entry = uri && this.entries.get(uri);
      if (entry && entry.image && entry.loading) {
        return;
      }
    }
    const changed = [];
    for (const [uri, entry] of this.entries) {
      if (entry.replacement) {
        entry.image = entry.replacement;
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
