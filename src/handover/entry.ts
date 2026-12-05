/**
 * 交接班专册条目（task 28）：
 * - HandoverEntry（请求号 / 责任人 / 已耗时 / 依据条款 / 下一班动作 / 交班签字 / 接班签字 / 交班时刻）；
 * - 院内可配置 handover_fields[]：默认字段只取可判定条款，pending.json 的经验推断项不外显；
 * - 缺字段条目标 needs_human；已耗时按 raised_at 到交班时刻计算。
 */
import type { BasisRef, DutyRequest, HandoverEntry } from '../ingest/types.ts';
import type { BasisTable } from '../rules/loader.ts';
import { findRule } from '../rules/loader.ts';
import { parseLocal } from '../time.ts';
import { readFileSync } from 'node:fs';

/** 默认专册字段（全部来自可判定条款，经验推断项不进这里）。 */
export const DEFAULT_HANDOVER_FIELDS = [
  'request_no', 'assignee', 'elapsed', 'basis', 'next_shift_action',
  'handover_signature', 'takeover_signature', 'handover_at',
] as const;

/** 从 pending.json 读经验推断项的 topic（用于确认它们不出现在默认字段里）。 */
export function pendingTopics(pendingPath: string): string[] {
  try {
    const doc = JSON.parse(readFileSync(pendingPath, 'utf8')) as { items: { topic: string; kind: string }[] };
    return doc.items.filter((i) => i.kind === '经验推断').map((i) => i.topic);
  } catch {
    return [];
  }
}

/** 已耗时（毫秒）：raised_at → 交班时刻；解析不出返回 0。 */
export function elapsedMs(raisedAt: string, handoverAt: string): number {
  const a = parseLocal(raisedAt.replace('T', ' ').replace('+08:00', ''));
  const b = parseLocal(handoverAt.replace('T', ' ').replace('+08:00', ''));
  if (!a || !b) return 0;
  return Math.max(0, b.getTime() - a.getTime());
}

export interface BuildEntryResult {
  entry: HandoverEntry;
  missingFields: string[];
}

/**
 * 专册条目共同依据 R-P1-08（交接班内容专册记录、双方共同签字确认）。
 * 这条对所有进入专册的条目都成立，所以它是每个条目的可回查条款出处；
 * 条款号与原句同样只取自依据表，不在代码里另写。找不到则不带（不臆造）。
 */
export function handoverBasisRef(table: BasisTable): BasisRef[] {
  const rule = findRule(table, 'R-P1-08');
  return rule ? [{ rule_id: rule.rule_id, clause: rule.clause, quote: rule.quote }] : [];
}

/**
 * 合并条目的可回查依据：分类阶段挂的临床依据 + 专册阶段的 R-P1-08，按 rule_id 去重。
 */
export function withHandoverBasis(refs: BasisRef[], handover: BasisRef[]): BasisRef[] {
  const seen = new Set(refs.map((r) => r.rule_id));
  const merged = [...refs];
  for (const r of handover) {
    if (!seen.has(r.rule_id)) {
      merged.push(r);
      seen.add(r.rule_id);
    }
  }
  return merged;
}

/**
 * 由 DutyRequest 构造专册条目；缺字段列出来（调用方据此标 needs_human）。
 * handoverRefs 为专册阶段共同依据（R-P1-08），合并进条目的依据栏供可回查；
 * missingFields 仍只看分类阶段依据，避免把「无法判定」伪装成可自动判定。
 */
export function buildEntry(
  req: DutyRequest,
  handoverAt: string,
  handoverRefs: BasisRef[] = [],
): BuildEntryResult {
  const missing: string[] = [];
  if (!req.assignee) missing.push('assignee');
  if (!req.handover_from) missing.push('handover_signature');
  if (!req.handover_to) missing.push('takeover_signature');
  if (req.basis_refs.length === 0) missing.push('basis');

  const nextAction = req.urgency === '急危重'
    ? '床旁交班，接班人当面核对后签字'
    : req.basis_refs.length > 0
      ? `按 ${req.basis_refs.map((b) => b.rule_id).join('/')} 跟进至闭环`
      : '交总值班确认下一班动作';

  return {
    entry: {
      request_no: req.request_no,
      assignee: req.assignee,
      elapsed_ms: elapsedMs(req.raised_at, handoverAt),
      basis_refs: withHandoverBasis(req.basis_refs, handoverRefs),
      next_shift_action: nextAction,
      handover_signature: req.handover_from,
      takeover_signature: req.handover_to,
      handover_at: handoverAt,
    },
    missingFields: missing,
  };
}

/** 班次切换：未闭环条目整体移交，保留依据与已耗时（由调用方用 state-machine 推进，这里产出条目）。 */
export function buildBatchEntries(
  requests: DutyRequest[],
  handoverAt: string,
  handoverRefs: BasisRef[] = [],
): { entries: HandoverEntry[]; needsHuman: string[] } {
  const entries: HandoverEntry[] = [];
  const needsHuman: string[] = [];
  for (const r of requests) {
    const { entry, missingFields } = buildEntry(r, handoverAt, handoverRefs);
    entries.push(entry);
    if (missingFields.length > 0) needsHuman.push(r.request_no);
  }
  return { entries, needsHuman };
}
