/**
 * 终端定宽：中文按两列宽计算，数字右对齐时也按显示宽度算，
 * 保证交班清单在终端里逐行等宽、可扫读。
 */

const WIDE_RANGES: [number, number][] = [
  [0x1100, 0x115f],
  [0x2e80, 0x303e],
  [0x3041, 0x33ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xa000, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe4f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x20000, 0x2fffd],
  [0x30000, 0x3fffd],
];

/** 字符串在等宽终端里占的列数。 */
export function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    const wide = WIDE_RANGES.some(([lo, hi]) => code >= lo && code <= hi);
    width += wide ? 2 : 1;
  }
  return width;
}

/** 按显示宽度补齐（截断到 max，超出用 … 收尾）。 */
export function padDisplay(text: string, max: number, align: 'left' | 'right' = 'left'): string {
  const clipped = displayWidth(text) > max ? clip(text, max) : text;
  const pad = max - displayWidth(clipped);
  if (pad <= 0) return clipped;
  return align === 'left' ? clipped + ' '.repeat(pad) : ' '.repeat(pad) + clipped;
}

function clip(text: string, max: number): string {
  let out = '';
  let width = 0;
  for (const ch of text) {
    const w = displayWidth(ch);
    if (width + w > max - 1) {
      out += '…';
      return out;
    }
    out += ch;
    width += w;
  }
  return out;
}
