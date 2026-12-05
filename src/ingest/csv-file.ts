/**
 * CSV 读取（RFC4180 风格）：纸质值班本转录件 + 科室群导出。
 * 支持带引号的字段（字段内可含逗号与换行）、CRLF 行尾、BOM。
 */

import { readFileSync } from 'node:fs';
import { decodeText } from './encoding.ts';

export interface ParsedCsv {
  header: string[];
  /** 数据行：每行是原始字段数组（未做列映射） */
  rows: string[][];
  /** 每个数据行在文件里的行号（含表头，从 1 起），用于 source_ref 与脏行定位 */
  line_numbers: number[];
  /** 非 UTF-8 但已转码保留的行号 */
  recovered_lines: number[];
  encoding: string;
}

/** 把整段文本切成 CSV 行（引号内换行不切行）。 */
export function parseCsv(text: string): { header: string[]; rows: string[][]; line_numbers: number[] } {
  const rows: string[][] = [];
  const line_numbers: number[] = [];
  let field = '';
  let row: string[] = [];
  let inQuotes = false;
  let line = 1;
  let rowStartLine = 1;
  let sawAnyChar = false;

  const pushField = () => {
    row.push(field);
    field = '';
  };
  const pushRow = () => {
    pushField();
    // 丢掉完全空白的尾行
    if (!(row.length === 1 && row[0]?.trim() === '')) {
      rows.push(row);
      line_numbers.push(rowStartLine);
    }
    row = [];
    rowStartLine = line;
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
        if (ch === '\n') line += 1;
      }
      sawAnyChar = true;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      sawAnyChar = true;
      continue;
    }
    if (ch === ',') {
      pushField();
      sawAnyChar = true;
      continue;
    }
    if (ch === '\r') {
      continue;
    }
    if (ch === '\n') {
      line += 1;
      pushRow();
      sawAnyChar = false;
      rowStartLine = line;
      continue;
    }
    field += ch;
    sawAnyChar = true;
  }
  if (sawAnyChar || field.length > 0 || row.length > 0) {
    pushRow();
  }

  const header = rows.shift() ?? [];
  const headerLine = line_numbers.shift() ?? 1;
  // 数据行行号以表头行为基准重算：表头第 headerLine 行，第 i 条数据行行号 = headerLine + i + 1
  const recalculated = rows.map((_, i) => headerLine + i + 1);
  return { header, rows, line_numbers: recalculated };
}

/** 读一个值班登记 CSV 文件（自动探测编码）。 */
export function readCsvFile(path: string): ParsedCsv {
  const buf = readFileSync(path);
  const decoded = decodeText(buf);
  const parsed = parseCsv(decoded.text);
  return {
    ...parsed,
    recovered_lines: decoded.recovered_lines,
    encoding: decoded.encoding,
  };
}
