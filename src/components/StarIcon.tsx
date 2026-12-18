import Svg, { Path, type SvgProps } from 'react-native-svg';

// 五个外角各用一段与两侧相切的短曲线收圆。
const STAR_PATH = `
  M9.40 2.59 Q10 1 10.60 2.59 L12.23 6.93
  L16.86 7.14 Q18.56 7.22 17.23 8.28 L13.61 11.17
  L14.84 15.64 Q15.29 17.28 13.87 16.35 L10 13.8
  L6.13 16.35 Q4.71 17.28 5.16 15.64 L6.39 11.17
  L2.77 8.28 Q1.44 7.22 3.14 7.14 L7.77 6.93 Z
`;

/** 收藏标记默认实心，操作按钮通过 fill 切换选中状态。 */
export function StarIcon({
  size,
  color,
  stroke = color,
  fill = color,
  ...props
}: SvgProps & { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 20 20" {...props}>
      <Path
        d={STAR_PATH}
        fill={fill}
        stroke={stroke}
        strokeWidth={fill === 'none' ? 1.5 : 1}
        strokeLinejoin="round"
      />
    </Svg>
  );
}
