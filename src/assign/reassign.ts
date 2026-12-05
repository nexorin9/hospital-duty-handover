/**
 * 拒收 / 退回重填 / 当班人换班改派（task 24）：留痕不改历史。
 * - 拒收 → status=rejected + 原因；
 * - 退回 → returned 后回到 open 待重填；
 * - 换班改派 → 未闭环条目整体改派给下一班责任人，追加一行（前手/后手/时刻/原因），
 *   历史行不动（移交链只增不改，见 state/store.ts）。
 */
import type { DutyStatus } from '../ingest/types.ts';
import { appendChain, type PersistedState, type ChainRecord } from '../state/store.ts';

/** 合法迁移边表（与 handover 状态机共用口径）。 */
export const LEGAL_EDGES: Record<DutyStatus, DutyStatus[]> = {
  open: ['assigned', 'rejected', 'returned'],
  assigned: ['acknowledged', 'rejected', 'returned', 'open'],
  acknowledged: ['handed_over', 'returned'],
  handed_over: ['closed', 'returned'],
  closed: [],
  rejected: ['open'],
  returned: ['open'],
};

export function canTransition(from: DutyStatus, to: DutyStatus): boolean {
  return LEGAL_EDGES[from].includes(to);
}

export interface ReassignResult {
  state: PersistedState;
  error?: string;
}

/** 拒收：assigned/open → rejected。 */
export function rejectRequest(state: PersistedState, requestNo: string, reason: string, at: string): ReassignResult {
  const from = state.status[requestNo] ?? 'open';
  if (!canTransition(from, 'rejected')) {
    return { state, error: `非法迁移 ${from}→rejected` };
  }
  const next = { ...state, status: { ...state.status, [requestNo]: 'rejected' as DutyStatus } };
  const record: ChainRecord = { request_no: requestNo, from: state.chain.at(-1)?.to ?? null, to: null, at, clause: null, reason: `拒收：${reason}` };
  return { state: appendChain(next, record) };
}

/** 退回重填：→ returned，再回到 open（两步都留痕）。 */
export function returnForRefill(state: PersistedState, requestNo: string, reason: string, at: string): ReassignResult {
  const from = state.status[requestNo] ?? 'open';
  if (!canTransition(from, 'returned')) {
    return { state, error: `非法迁移 ${from}→returned` };
  }
  let next = { ...state, status: { ...state.status, [requestNo]: 'returned' as DutyStatus } };
  next = appendChain(next, { request_no: requestNo, from: null, to: null, at, clause: null, reason: `退回重填：${reason}` });
  next = { ...next, status: { ...next.status, [requestNo]: 'open' as DutyStatus } };
  return { state: next };
}

/** 换班改派：把一批未闭环请求的责任人整体改到 newAssignee，逐条追加移交链一行。 */
export function reassignBatch(
  state: PersistedState,
  requestNos: string[],
  newAssignee: string,
  at: string,
  reason: string,
): ReassignResult {
  let next = state;
  for (const no of requestNos) {
    const prev = next.chain.filter((c) => c.request_no === no).at(-1)?.to ?? null;
    next = appendChain(next, {
      request_no: no, from: prev, to: newAssignee, at,
      clause: 'R-P1-08', reason: `换班改派：${reason}`,
    });
  }
  return { state: next };
}
