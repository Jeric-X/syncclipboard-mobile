import Svg, { Path, type SvgProps } from 'react-native-svg';

/** 图片预览和设置页共用的方框铅笔。 */
export function EditIcon({ color, stroke = color, ...props }: SvgProps) {
  return (
    <Svg
      viewBox="0 0 24 24"
      stroke={stroke}
      strokeWidth={1.95}
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <Path d="M12 4H7Q3 4 3 8V17Q3 21 7 21H16Q20 21 20 17V12" />
      <Path d="M9 15L9.9 11.45L18.4 2.95A1.88 1.88 0 0 1 21.05 5.6L12.55 14.1Z" />
    </Svg>
  );
}
