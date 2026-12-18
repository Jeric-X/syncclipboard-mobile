import type { CustomAccent } from './accent';

/** 三个分量均归一化到 0–1，与调色盘上的坐标对应。 */
export type Hsv = { h: number; s: number; v: number };

export function hexToHsv(hex: CustomAccent, previousHue = 0): Hsv {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const v = Math.max(r, g, b);
  const delta = v - Math.min(r, g, b);
  if (delta === 0) {
    return { h: previousHue, s: 0, v };
  }
  let sector: number;
  if (v === r) {
    sector = (g - b) / delta;
  } else if (v === g) {
    sector = 2 + (b - r) / delta;
  } else {
    sector = 4 + (r - g) / delta;
  }
  return { h: ((sector + 6) % 6) / 6, s: delta / v, v };
}

export function hsvToHex({ h, s, v }: Hsv): CustomAccent {
  function channel(n: number) {
    const k = (n + h * 6) % 6;
    const value = v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1)));
    return Math.round(255 * value)
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  }
  return `#${channel(5)}${channel(3)}${channel(1)}`;
}
