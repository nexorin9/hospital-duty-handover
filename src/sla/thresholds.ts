/**
 * 三段时限阈值（task 9）：阈值只从依据表 R-P1-09 的 sla_minutes 读取，
 * 代码里不另写数字。三段：首响 / 下一响 / 交班前闭环。
 *
 * 依据表只明确给出「急会诊 10 分钟 / 普通 24 小时」两段；第三段「交班前闭环」
 * 的制度原句是「值班期间所有诊疗活动及时记入病历」（R-P1-07），未给具体分钟数，
 * 因此第三段阈值取「班次窗口结束时刻」而非一个臆造的分钟数。
 */
import type { BasisTable } from '../rules/loader.ts';
import { findRule } from '../rules/loader.ts';

export interface SlaThresholds {
  /** 首响时限（分钟）与来源条款 */
  firstResponse: { minutes: number; rule_id: string; clause: string };
  /** 下一响时限（分钟）= 普通会诊 24h，来源条款 */
  nextResponse: { minutes: number; rule_id: string; clause: string };
  /** 交班前闭环：无制度分钟数，取班次结束时刻，来源条款 */
  beforeHandover: { mode: 'shift_end'; rule_id: string; clause: string };
}

/** 从依据表读出三段阈值；缺条款直接报错（不静默用默认数字）。 */
export function loadThresholds(basis: BasisTable): SlaThresholds {
  const r9 = findRule(basis, 'R-P1-09');
  const r7 = findRule(basis, 'R-P1-07');
  if (!r9 || !r9.sla_minutes) {
    throw new Error('依据表缺 R-P1-09 的 sla_minutes，时限阈值无法从制度读取');
  }
  const urgent = r9.sla_minutes['急'];
  const normal = r9.sla_minutes['普通'];
  if (typeof urgent !== 'number' || typeof normal !== 'number') {
    throw new Error('R-P1-09 缺「急」或「普通」时限数字');
  }
  return {
    firstResponse: { minutes: urgent, rule_id: r9.rule_id, clause: r9.clause },
    nextResponse: { minutes: normal, rule_id: r9.rule_id, clause: r9.clause },
    beforeHandover: {
      mode: 'shift_end',
      rule_id: r7?.rule_id ?? 'R-P1-07',
      clause: r7?.clause ?? '五(2)-7',
    },
  };
}

/** 某条请求适用的首响时限（分钟）：急 / 急危重 → 10，其余 → 24h，均来自依据表。 */
export function firstResponseMinutes(thresholds: SlaThresholds, urgency: string): number {
  return urgency === '急' || urgency === '急危重'
    ? thresholds.firstResponse.minutes
    : thresholds.nextResponse.minutes;
}
