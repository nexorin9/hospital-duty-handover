/**
 * 表头别名映射：纸质值班本转录件与科室群导出的列名不统一
 * （「登记时间」/「提出时间」/「时间」，「科室」/「请求科室」……），
 * 这里只做列名对齐，不猜内容。
 */

export type CanonicalColumn =
  | 'raised_at'
  | 'channel'
  | 'requester_dept'
  | 'title'
  | 'raw_text'
  | 'request_no';

/** 规范列 → 同义列名（全部小写去空白后比较）。 */
export const HEADER_ALIASES: Record<CanonicalColumn, string[]> = {
  raised_at: ['登记时间', '提出时间', '登记时刻', '报修时间', '来电时间', '时间', '登记日期时间'],
  channel: ['来源', '渠道', '登记渠道', '提交方式', '来源渠道'],
  requester_dept: ['科室', '请求科室', '提出科室', '科室名称', '申请科室', '需求科室'],
  title: ['事项', '请求事项', '事项名称', '标题', '事由', '内容摘要'],
  raw_text: ['原文', '原始内容', '登记内容', '详情', '详情描述', '备注', '原始登记'],
  request_no: ['请求号', '请求编号', '值班请求编号', '单号'],
};

/** 必填列：缺任何一列都读不了这张表。 */
export const REQUIRED_COLUMNS: CanonicalColumn[] = ['raised_at', 'title', 'raw_text'];

export interface HeaderMap {
  /** 规范列 → 该列在数据行里的下标 */
  index: Record<CanonicalColumn, number>;
  /** 规范列 → 实际读到的列名 */
  actual: Partial<Record<CanonicalColumn, string>>;
}

export class ColumnMissingError extends Error {
  readonly code = 'COLUMN_MISSING';
  readonly missing: string[];
  readonly actual_headers: string[];
  constructor(missing: string[], actualHeaders: string[]) {
    super(
      `值班登记表缺少必需列：${missing.join('、')}；实际表头：${actualHeaders.join('、')}`,
    );
    this.name = 'ColumnMissingError';
    this.missing = missing;
    this.actual_headers = actualHeaders;
  }
}

function normalizeHeader(raw: string): string {
  return raw.replace(/^﻿/, '').trim().replace(/\s+/g, '');
}

/**
 * 把表头映射到规范列。缺必需列抛 ColumnMissingError（错误体里带实际表头）。
 */
export function mapHeaders(headerRow: string[]): HeaderMap {
  const normalized = headerRow.map(normalizeHeader);
  const index = {} as Record<CanonicalColumn, number>;
  const actual: Partial<Record<CanonicalColumn, string>> = {};

  for (const [canonical, aliases] of Object.entries(HEADER_ALIASES) as [
    CanonicalColumn,
    string[],
  ][]) {
    const aliasSet = aliases.map(normalizeHeader);
    const at = normalized.findIndex((h) => aliasSet.includes(h));
    if (at >= 0) {
      index[canonical] = at;
      actual[canonical] = headerRow[at]?.trim() ?? '';
    }
  }

  const missing = REQUIRED_COLUMNS.filter((c) => index[c] === undefined).map(
    (c) => HEADER_ALIASES[c][0] as string,
  );
  if (missing.length > 0) {
    throw new ColumnMissingError(missing, headerRow.map((h) => h.trim()));
  }

  return { index, actual };
}
