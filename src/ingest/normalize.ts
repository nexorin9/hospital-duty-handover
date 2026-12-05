/**
 * 归一：把一行值班登记读成内部主结构 DutyRequest。
 * 只做结构归一，不猜内容；要素缺失一律留空 + 标 needs_human。
 * 脏行跳过并计数，不静默。
 */

import { createHash } from 'node:crypto';
import { mapHeaders, type HeaderMap } from './headers.ts';
import { extractClockTime, parseLocal, toLocalIso } from '../time.ts';
import type { ShiftRef } from '../shifts.ts';
import { shiftBounds } from '../shifts.ts';
import type { Channel, DutyRequest, RowIssue } from './types.ts';

/** 原文长度上限：超过这个长度的行按「超长原文」计数（疑似导出串行或粘贴事故）。 */
export const MAX_RAW_TEXT_LENGTH = 500;

/** 来源列 → 渠道枚举。认不出的来源按纸质转录兜底，并在 flags 里留痕。 */
export const CHANNEL_BY_SOURCE: Record<string, Channel> = {
  电话: 'phone',
  电话登记: 'phone',
  来电: 'phone',
  科室群: 'im',
  微信群: 'im',
  企业微信: 'im',
  群消息: 'im',
  纸质: 'paper',
  值班本: 'paper',
  纸质值班本: 'paper',
  手工登记: 'paper',
  OA: 'oa',
  OA登记: 'oa',
  协同办公: 'oa',
};

export function channelFromSource(raw: string): { channel: Channel; guessed: boolean } {
  const key = raw.trim();
  if (key === '') return { channel: 'paper', guessed: true };
  const hit = CHANNEL_BY_SOURCE[key] ?? CHANNEL_BY_SOURCE[key.toUpperCase()];
  if (hit) return { channel: hit, guessed: false };
  return { channel: 'paper', guessed: true };
}

/** 幂等键三段式：sha256(request_no|channel|raised_at)。 */
export function idempotencyKey(requestNo: string, channel: Channel, raisedAt: string): string {
  return createHash('sha256')
    .update(`${requestNo}|${channel}|${raisedAt}`)
    .digest('hex');
}

/** 由班次与行号生成稳定的请求号。 */
export function requestNoFor(ref: ShiftRef, lineNo: number): string {
  const compact = ref.date.replace(/-/g, '');
  return `DR-${compact}-${ref.shift.code}-${String(lineNo).padStart(3, '0')}`;
}

export interface NormalizeInput {
  header: string[];
  rows: string[][];
  lineNumbers: number[];
  /** 班次引用（决定请求号与班次窗口） */
  shift: ShiftRef;
  /** 来源引用前缀，例如 inbox/2026-11-18-夜/requests.csv */
  sourceRefBase: string;
  /** 取数形态 */
  ingestedVia?: 'file' | 'db' | 'api';
}

export interface NormalizeOutput {
  requests: DutyRequest[];
  issues: RowIssue[];
  total_rows: number;
  accepted: number;
  skipped: number;
}

/**
 * 归一整个文件。缺列（表头层面）由 mapHeaders 抛 ColumnMissingError；
 * 行层面的脏行在这里被计数并跳过。
 */
export function normalizeRows(input: NormalizeInput): NormalizeOutput {
  const { header, rows, lineNumbers, shift, sourceRefBase } = input;
  const ingestedVia = input.ingestedVia ?? 'file';
  const headers: HeaderMap = mapHeaders(header);
  const bounds = shiftBounds(shift);
  const issues: RowIssue[] = [];
  const requests: DutyRequest[] = [];

  rows.forEach((fields, i) => {
    const lineNo = lineNumbers[i] ?? i + 2;
    const at = (col: keyof HeaderMap['index']): string => {
      const idx = headers.index[col];
      if (idx === undefined) return '';
      return (fields[idx] ?? '').trim();
    };

    // 1) 字段数不齐 → 缺列脏行
    if (fields.length !== header.length) {
      issues.push({
        line_no: lineNo,
        code: fields.length < header.length ? 'ROW_FIELD_MISSING' : 'ROW_FIELD_EXTRA',
        detail:
          fields.length < header.length
            ? `该行只有 ${fields.length} 个字段，表头 ${header.length} 个（缺 ${header.length - fields.length} 列）`
            : `该行有 ${fields.length} 个字段，表头 ${header.length} 个（多 ${fields.length - header.length} 列）`,
      });
      return;
    }

    const raisedRaw = at('raised_at');
    const title = at('title');
    const rawText = at('raw_text');
    const dept = at('requester_dept');
    const sourceRaw = at('channel');

    // 2) 关键字段为空 → 脏行
    if (raisedRaw === '' || title === '' || rawText === '') {
      const empty: string[] = [];
      if (raisedRaw === '') empty.push('登记时间');
      if (title === '') empty.push('事项');
      if (rawText === '') empty.push('原文');
      issues.push({
        line_no: lineNo,
        code: 'EMPTY_KEY_FIELD',
        detail: `关键字段为空：${empty.join('、')}`,
      });
      return;
    }

    // 3) 原文超长 → 脏行
    if (rawText.length > MAX_RAW_TEXT_LENGTH) {
      issues.push({
        line_no: lineNo,
        code: 'OVERLONG_TEXT',
        detail: `原文 ${rawText.length} 字，超过上限 ${MAX_RAW_TEXT_LENGTH} 字`,
      });
      return;
    }

    // 4) 登记时间无法解析 → 脏行
    const raisedAt = parseLocal(raisedRaw);
    if (!raisedAt) {
      issues.push({
        line_no: lineNo,
        code: 'TIME_PARSE_ERROR',
        detail: `登记时间「${raisedRaw}」无法解析`,
      });
      return;
    }

    // 5) 登记时刻不在本班次窗口 → 疑为上一班记录混入，脏行
    if (raisedAt < bounds.start || raisedAt >= bounds.end) {
      issues.push({
        line_no: lineNo,
        code: 'TIME_OUT_OF_WINDOW',
        detail:
          `登记时间 ${toLocalIso(raisedAt)} 不在 ${shift.shift.label}窗口 ` +
          `(${toLocalIso(bounds.start)} ~ ${toLocalIso(bounds.end)}) 内`,
      });
      return;
    }

    // 6) 时间倒挂：原文所述事件时刻晚于登记时刻 → 登记早于发生，脏行
    const clock = extractClockTime(`${title} ${rawText}`);
    if (clock) {
      const eventAt = new Date(raisedAt.getTime() + (clock.hour * 60 + clock.minute) * 60_000);
      if (eventAt > raisedAt) {
        issues.push({
          line_no: lineNo,
          code: 'TIME_REVERSED',
          detail:
            `原文所述事件时刻 ${String(clock.hour).padStart(2, '0')}:${String(clock.minute).padStart(2, '0')} ` +
            `晚于登记时刻 ${toLocalIso(raisedAt)}，登记时间倒挂`,
        });
        return;
      }
    }

    const requestNo = requestNoFor(shift, lineNo);
    const { channel, guessed } = channelFromSource(sourceRaw);
    const flags: string[] = [];
    if (guessed) flags.push('channel_unmapped');
    if (dept === '') flags.push('needs_human');

    requests.push({
      request_no: requestNo,
      channel,
      raised_at: toLocalIso(raisedAt),
      raw_text: rawText,
      requester_dept: dept === '' ? null : dept,
      category: '无法判定',
      urgency: '无法判定',
      dept_hint: null,
      basis_refs: [],
      status: 'open',
      assignee: null,
      handover_from: null,
      handover_to: null,
      source_ref: `${sourceRefBase}#L${lineNo}`,
      ingested_via: ingestedVia,
      flags,
      idempotency_key: idempotencyKey(requestNo, channel, toLocalIso(raisedAt)),
    });
  });

  return {
    requests,
    issues,
    total_rows: rows.length,
    accepted: requests.length,
    skipped: issues.length,
  };
}
