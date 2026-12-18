import { Star } from 'react-native-feather';

/** 列表和缩略图使用与收藏筛选及图片预览相同的星形轮廓。 */
export function StarIcon({ size, color }: { size: number; color: string }) {
  return <Star width={size} height={size} stroke={color} fill={color} strokeWidth={1.5} />;
}
