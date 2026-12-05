/**
 * 跨班移交状态机（task 10）：8 态（open / assigned / acknowledged / handed_over /
 * closed + rejected / returned + 待确认中间态由 flags 表达），显式合法边表；
 * 非法转换返回错误码且不写盘；移交链只增不改；未闭环条目按 request_no 集合整体移交。
 */
import type { DutyStatus } from '../ingest/types.ts';
import { canTransition } from '../assign/reassign.ts';
import { appendChain, type PersistedState } from '../state/store.ts';

export interface TransitionResult {
  ok: boolean;
  code: string | null;
  state: PersistedState;
}

/** 终态集合：closed / rejected 不再参与移交。 */
export const TERMINAL_STATES: DutyStatus[] = ['closed', 'rejected'];
/** 未闭环：非终态即未闭环（含 open / assigned / acknowledged / handed_over / returned）。 */
export function isOpen(state: DutyStatus): boolean {
  return !TERMINAL_STATES.includes(state);
}

/** 执行状态迁移；非法边返回 ok=false 且 state 原样（不写盘）。 */
export function transition(
  state: PersistedState,
  requestNo: string,
  to: DutyStatus,
  at: string,
  opts: { from?: string; toStaff?: string; clause?: string; reason?: string } = {},
): TransitionResult {
  const from = state.status[requestNo] ?? 'open';
  if (!canTransition(from, to)) {
    return { ok: false, code: `ILLEGAL_TRANSITION_${from}_${to}`, state };
  }
  let next: PersistedState = {
    ...state,
    status: { ...state.status, [requestNo]: to },
  };
  if (to === 'handed_over') {
    next = appendChain(next, {
      request_no: requestNo,
      from: opts.from ?? null,
      to: opts.toStaff ?? null,
      at,
      clause: opts.clause ?? 'R-P1-08',
      reason: opts.reason ?? '跨班移交',
    });
  }
  return { ok: true, code: null, state: next };
}

/**
 * 班次切换整体移交：把 requestNos 集合里的未闭环条目从 fromStaff 改到 toStaff，
 * 逐条追加移交链（历史不改），状态推进到 handed_over（前提是双签已通过，见 signature.ts）。
 */
export function handoverBatch(
  state: PersistedState,
  requestNos: string[],
  fromStaff: string,
  toStaff: string,
  at: string,
): TransitionResult {
  let next = state;
  for (const no of requestNos) {
    const current = next.status[no] ?? 'open';
    if (!isOpen(current)) continue;
    // 未到 acknowledged 的先补到 acknowledged 再 handed_over（连续合法边）
    let st = next;
    if (current === 'open' || current === 'returned' || current === 'rejected') {
      const a = transition(st, no, 'assigned', at);
      if (!a.ok) return a;
      st = a.state;
    }
    if (st.status[no] === 'assigned') {
      const a = transition(st, no, 'acknowledged', at);
      if (!a.ok) return a;
      st = a.state;
    }
    const h = transition(st, no, 'handed_over', at, { from: fromStaff, toStaff, reason: '班次切换整体移交' });
    if (!h.ok) return h;
    next = h.state;
  }
  return { ok: true, code: null, state: next };
}
