/**
 * 容量轮转派单内核（task 8）：
 * 候选集 = 值班表在岗人 ∩ 允许名单，按 capacity 与已派计数挑下一位；
 * 轮转游标落 state.json（按 post 分别记），同输入 → 同结果（可复算）；
 * 候选集为空 → no_assignee 进待人工清单，不静默丢条目。
 */
import type { DutyRequest, RosterSlot } from '../ingest/types.ts';
import { filterEligible } from '../roster/eligibility.ts';
import { capacityByPost, staffWithCapacity, type CapacityEntry } from '../roster/capacity.ts';
import type { PersistedState } from '../state/store.ts';

export interface Assignment {
  request_no: string;
  assignee: string;
  post: string;
  /** 轮转游标序号 */
  cursor: number;
}

export interface AssignResult {
  assignments: Assignment[];
  /** 候选集为空的请求（进待人工清单） */
  noAssignee: { request_no: string; reason: string }[];
  /** 更新后的状态（游标/计数），由调用方落盘 */
  nextState: PersistedState;
}

/** 从请求里推断需要的岗位（科室简称 → 岗位；默认主诊）。 */
function postFor(req: DutyRequest): string {
  if (req.category === '会诊') return '主诊';
  if (req.category === '抢救') return '主诊';
  if (req.category === '转运') return '护士';
  if (req.category === '物资') return '后勤';
  if (req.category === '非诊疗事务') return '后勤';
  return '主诊';
}

/**
 * 轮转派单：按 post 分组，从候选里挑「游标指向之后」第一个还有容量的 staff_id。
 * 游标 = 上次派到该 post 的第几位；同批重跑不重复派给同一人直到容量用尽。
 */
export function assignRequests(
  requests: DutyRequest[],
  slots: RosterSlot[],
  state: PersistedState,
  allowedStaff: Set<string> | null = null,
): AssignResult {
  const eligible = filterEligible(slots);
  const pool = eligible.candidates.filter((s) => !allowedStaff || allowedStaff.has(s.staff_id));
  const entries: CapacityEntry[] = capacityByPost(pool, state.assignedCount);
  const cursors = { ...state.cursors };
  const assignedCount = { ...state.assignedCount };
  const assignments: Assignment[] = [];
  const noAssignee: { request_no: string; reason: string }[] = [];

  for (const req of requests) {
    // needs_human / 降级条目不自动派单
    if (req.flags.includes('needs_human') || req.flags.includes('degraded')) {
      noAssignee.push({ request_no: req.request_no, reason: '需人工确认（needs_human/degraded），不自动派单' });
      continue;
    }
    const post = postFor(req);
    // 固定候选名单（按 staff_id 排序），只保留还有容量的；轮转顺序不随 remaining 变化而重排
    const staff = staffWithCapacity(entries, post).slice().sort((a, b) => a.localeCompare(b));
    if (staff.length === 0) {
      noAssignee.push({ request_no: req.request_no, reason: `${post} 岗位无在岗候选或容量用尽` });
      continue;
    }
    const cursor = cursors[post] ?? 0;
    const index = cursor % staff.length;
    const chosen = staff[index]!;
    const chosenEntry = entries.find((e) => e.staff_id === chosen && e.post === post)!;
    chosenEntry.remaining -= 1;
    chosenEntry.assigned += 1;
    assignedCount[chosen] = (assignedCount[chosen] ?? 0) + 1;
    cursors[post] = cursor + 1;
    assignments.push({ request_no: req.request_no, assignee: chosen, post, cursor: cursor + 1 });
  }

  return {
    assignments, noAssignee,
    nextState: { ...state, cursors, assignedCount },
  };
}

/** 把派单结果写回请求的 assignee 与 status（assigned 仍需确认点①，见 task 30）。 */
export function applyAssignments(requests: DutyRequest[], result: AssignResult): DutyRequest[] {
  const byNo = new Map(result.assignments.map((a) => [a.request_no, a]));
  return requests.map((r) => {
    const a = byNo.get(r.request_no);
    return a ? { ...r, assignee: a.assignee } : r;
  });
}
