import { File } from 'expo-file-system';
import type { ImageRef } from 'expo-image';

export const GIF_FILE_LIMIT = 30 * 1024 * 1024;
const GIF_LIMIT = 100 * 1024 * 1024;
const GRID_LIMIT = 200 * 1024 * 1024;

/** 网格中单个 GIF 播放器的解码请求。首帧由静态缩略图池保管。 */
export interface GridGif {
  source: { uri: string; width: number; height: number; scale: number; gridGif: true };
  fitLongEdge: boolean;
  bytes: number;
}

/** 按挂载的播放器分配预算，同一文件过渡期间的多个视图分别计费。 */
export class GridGifPlayback {
  private readonly posters = new WeakMap<ImageRef, GridGif>();
  private readonly waiting = new Map<() => void, number>();
  private used = 0;

  // 返回 false 表示探测失败，刷新时应重试。已确认超限的首帧仍是有效结果。
  prepare(
    poster: ImageRef & { readonly gifMetadataBytes?: number },
    source: GridGif['source'],
    size: { width: number; height: number },
    fitLongEdge: boolean,
    previous?: GridGif
  ) {
    const metadata = poster.gifMetadataBytes ?? 0;
    if (metadata < 0) {
      return false;
    }
    const { width, height } = size;
    const short = Math.min(width, height);
    const long = Math.max(width, height);
    if (short <= 0 || source.width <= 0) {
      return false;
    }
    // SDWebImage 按长边缩放，Glide 按短边取不超过目标比例的二次幂采样倍率。
    const sample = fitLongEdge
      ? Math.max(1, long / source.width)
      : Math.max(1, 2 ** Math.floor(Math.log2(short / source.width)));
    const pixels = Math.ceil(width / sample) * Math.ceil(height / sample);
    // 为原始索引画布、合成缓冲区、上一帧、当前帧、下一帧和压缩数据预留空间。
    const decoded = width * height + pixels * 4 * 4 + metadata;
    if (!Number.isSafeInteger(decoded) || decoded > GIF_LIMIT) {
      return true;
    }
    try {
      const fileBytes = new File(source.uri).size;
      // Android 的网格 GIF 由 Glide 只读映射文件，压缩数据只计一份。
      const bytes = decoded + fileBytes;
      if (!fileBytes) {
        return false;
      }
      if (fileBytes <= GIF_FILE_LIMIT && bytes <= GIF_LIMIT) {
        // 换列时首帧尺寸会变，播放采样级别相同则无需重新排队或从头播放。
        const unchanged = previous?.bytes === bytes && previous.source.width === source.width;
        this.posters.set(poster, unchanged ? previous : { source, fitLongEdge, bytes });
      }
      return true;
    } catch {
      // 文件可能已被清理。继续显示已解码的首帧，刷新后再次读取。
      return false;
    }
  }

  get(poster: ImageRef) {
    return this.posters.get(poster);
  }

  disable(poster: ImageRef) {
    this.posters.delete(poster);
  }

  request(gif: GridGif, start: () => void) {
    this.waiting.set(start, gif.bytes);
    this.drain();
    return () => {
      if (!this.waiting.delete(start)) {
        this.used -= gif.bytes;
        this.drain();
      }
    };
  }

  private drain() {
    for (const [start, bytes] of this.waiting) {
      if (this.used + bytes <= GRID_LIMIT) {
        this.waiting.delete(start);
        this.used += bytes;
        start();
      }
    }
  }
}
