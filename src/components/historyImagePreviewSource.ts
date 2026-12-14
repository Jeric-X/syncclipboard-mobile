import { Platform, type ViewInstance, type LayoutRectangle } from 'react-native';

/** 缩略图在窗口中的可见区域，以及裁切前图片容器的尺寸与中心。 */
export interface PreviewSource extends LayoutRectangle {
  imageWidth: number;
  imageHeight: number;
  centerX: number;
  centerY: number;
  radius: number;
  resizeMode: 'contain' | 'cover';
}

/** 只用滚动区域内可见的缩略图部分作为进出预览的动画起点。 */
export function measurePreviewSource(
  image: Pick<ViewInstance, 'getBoundingClientRect' | 'ownerDocument'> | null | undefined,
  viewport: Pick<ViewInstance, 'getBoundingClientRect'> | null | undefined,
  radius: number,
  resizeMode: PreviewSource['resizeMode']
): PreviewSource | null {
  const rect = image?.getBoundingClientRect();
  const bounds = viewport?.getBoundingClientRect();
  if (!rect || !bounds) {
    return null;
  }
  const x = Math.max(rect.left, bounds.left);
  const y = Math.max(rect.top, bounds.top);
  const width = Math.min(rect.right, bounds.right) - x;
  const height = Math.min(rect.bottom, bounds.bottom) - y;
  if (width <= 0 || height <= 0) {
    return null;
  }
  // Android 的窗口测量以可见区域为原点，透明状态栏下的预览从应用根视图原点绘制。
  const root =
    Platform.OS === 'android'
      ? image?.ownerDocument?.documentElement.getBoundingClientRect()
      : null;
  const originX = root?.x ?? 0;
  const originY = root?.y ?? 0;
  return {
    x: x - originX,
    y: y - originY,
    width,
    height,
    radius,
    resizeMode,
    imageWidth: rect.width,
    imageHeight: rect.height,
    centerX: rect.x + rect.width / 2 - originX,
    centerY: rect.y + rect.height / 2 - originY,
  };
}
