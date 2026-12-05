/**
 * 人工确认点①派单确认（task 30）：
 * - 派单计划 assign-plan.csv（请求号 / 建议责任人 / 依据条款 / 容量占用），未签认前不写状态；
 * - 签认命令：确认单条 / 批量 / 退回重填，写入签认人与签认时刻；
 * - 硬约束：签认后才落 assigned，未签认条目在导出包标待确认、不进已派清单。
 */
import type { DutyRequest } from '../ingest/types.ts';
import { writeCsv } from '../export/csv.ts';
import type { PersistedState } from '../state/store.ts';
import type { Assignment } from './engine.ts';

export interface SignRecord {
  request_no: string;
  signer: string;
  signed_at: string;
  action: 'confirm' | 'return';
  reason?: string;
}

export interface PlanRow {
  request_no: string;
  suggested_assignee: string;
  basis: string;
  capacity_used: number;
  confirmed: boolean;
}

/** 生成派单计划（未签认 confirmed=false）。 */
export function buildPlan(
  requests: DutyRequest[],
  assignments: Assignment[],
  state: PersistedState,
): PlanRow[] {
  const byNo = new Map(assignments.map((a) => [a.request_no, a]));
  return requests.map((r) => {
    const a = byNo.get(r.request_no);
    return {
      request_no: r.request_no,
      suggested_assignee: a?.assignee ?? '',
      basis: r.basis_refs.map((b) => b.rule_id).join('/'),
      capacity_used: a ? 1 : 0,
      confirmed: false,
    };
  });
}

/** 落盘派单计划 CSV。 */
export function writePlan(path: string, rows: PlanRow[]): void {
  writeCsv(
    path,
    ['请求号', '建议责任人', '依据条款', '容量占用', '签认状态'],
    rows.map((r) => [r.request_no, r.suggested_assignee, r.basis, r.capacity_used, r.confirmed ? '已签认' : '待确认']),
  );
}

/**
 * 应用签认记录：confirm → status=assigned（写 assignee）；return → returned 后回 open。
 * 未签认条目保持 status=open，导出时标待确认。
 */
export function applySignoffs(
  requests: DutyRequest[],
  plan: PlanRow[],
  signoffs: SignRecord[],
  assignments: Assignment[],
): { requests: DutyRequest[]; plan: PlanRow[]; signed: string[]; returned: string[] } {
  const signByNo = new Map(signoffs.map((s) => [s.request_no, s]));
  const assignByNo = new Map(assignments.map((a) => [a.request_no, a]));
  const signed: string[] = [];
  const returned: string[] = [];

  const nextRequests = requests.map((r) => {
    const s = signByNo.get(r.request_no);
    if (!s) return { ...r, flags: [...new Set([...r.flags, 'pending_confirm'])] };
    if (s.action === 'confirm') {
      signed.push(r.request_no);
      const a = assignByNo.get(r.request_no);
      return { ...r, status: 'assigned' as const, assignee: a?.assignee ?? r.assignee };
    }
    returned.push(r.request_no);
    return { ...r, status: 'returned' as const };
  });

  const nextPlan = plan.map((p) => {
    const s = signByNo.get(p.request_no);
    if (!s) return p;
    return { ...p, confirmed: s.action === 'confirm' };
  });
  return { requests: nextRequests, plan: nextPlan, signed, returned };
}
