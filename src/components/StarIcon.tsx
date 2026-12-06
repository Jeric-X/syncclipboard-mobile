import React from 'react';
import Svg, { Path } from 'react-native-svg';

// 五个外角各用一段与两侧相切的短曲线收圆。
const STAR_PATH = `
  M9.40 2.59 Q10 1 10.60 2.59 L12.23 6.93
  L16.86 7.14 Q18.56 7.22 17.23 8.28 L13.61 11.17
  L14.84 15.64 Q15.29 17.28 13.87 16.35 L10 13.8
  L6.13 16.35 Q4.71 17.28 5.16 15.64 L6.39 11.17
  L2.77 8.28 Q1.44 7.22 3.14 7.14 L7.77 6.93 Z
`;

interface StarIconProps {
  size: number;
  color: string;
  filled?: boolean;
}

export function StarIcon({ size, color, filled = true }: StarIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 20 20">
      <Path
        d={STAR_PATH}
        fill={filled ? color : 'none'}
        stroke={color}
        strokeWidth={filled ? 1 : 1.5}
        strokeLinejoin="round"
      />
    </Svg>
  );
}
