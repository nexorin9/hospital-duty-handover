/**
 * CSV 写出：清单类产物（跨班移交清单等）统一走这里，转义规则与 RFC4180 对齐。
 */

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function csvEscape(value: string | number | null | undefined): string {
  const text = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function toCsvRow(values: (string | number | null | undefined)[]): string {
  return values.map(csvEscape).join(',');
}

/** 写一个 CSV 文件（自动建目录，UTF-8 不带 BOM —— Excel 打开中文需另存时再选 UTF-8）。 */
export function writeCsv(
  path: string,
  header: string[],
  rows: (string | number | null | undefined)[][],
): void {
  mkdirSync(dirname(path), { recursive: true });
  const lines = [toCsvRow(header), ...rows.map(toCsvRow)];
  writeFileSync(path, `${lines.join('\n')}\n`, 'utf8');
}
