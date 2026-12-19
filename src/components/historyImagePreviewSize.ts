import { File, FileMode } from 'expo-file-system';
import { Image, Platform } from 'react-native';

// 相邻页也会挂载。单张预览按 RGBA 约 48 MiB 预算，另限超长图的边长。
const MAX_PREVIEW_PIXELS = 12 * 1024 * 1024;
const MAX_PREVIEW_EDGE = 10240;

export type PreviewSize = {
  width: number;
  height: number;
  decodeSize?: 'original' | number;
};

// Android 的 Glide 动图解码器不一定遵守目标尺寸。只对 JPEG 和确认静态的 PNG
// 使用长边目标。APNG 必须在 IDAT 前声明 acTL，文件头不完整时沿用原有加载器。
async function supportsBoundedDecode(uri: string) {
  const handle = new File(uri).open(FileMode.ReadOnly);
  try {
    const bytes = await handle.readBytes(32 * 1024);
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 8) {
      return false;
    }
    if (data.getUint16(0) === 0xffd8 && bytes[2] === 0xff) {
      return true;
    }
    if (data.getUint32(0) !== 0x89504e47 || data.getUint32(4) !== 0x0d0a1a0a) {
      return false;
    }
    for (let offset = 8; offset + 8 <= bytes.length; offset += 12 + data.getUint32(offset)) {
      const type = data.getUint32(offset + 4);
      if (type === 0x6163544c) {
        // acTL
        return false;
      }
      if (type === 0x49444154) {
        // IDAT
        return true;
      }
    }
    return false;
  } finally {
    handle.close();
  }
}

/** 对原图和加载回调返回的尺寸使用相同的布局限制。 */
export function boundedPreviewSize({ width, height }: PreviewSize): PreviewSize {
  const downsample = Math.max(
    1,
    Math.max(width, height) / MAX_PREVIEW_EDGE,
    Math.sqrt((width * height) / MAX_PREVIEW_PIXELS)
  );
  return { width: width / downsample, height: height / downsample };
}

/** 只有确认原始尺寸在预算内时才关闭降采样。 */
export async function measurePreview(uri: string): Promise<PreviewSize | null> {
  const original = await Image.getSize(uri);
  if (original.width <= 0 || original.height <= 0) {
    return null;
  }
  const size = boundedPreviewSize(original);
  if (size.width === original.width && size.height === original.height) {
    return { ...size, decodeSize: 'original' };
  }
  if (Platform.OS === 'android') {
    const supported = await supportsBoundedDecode(uri).catch(() => false);
    if (!supported) {
      return size;
    }
  }
  return { ...size, decodeSize: Math.floor(Math.max(size.width, size.height)) };
}
