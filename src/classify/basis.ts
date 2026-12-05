/**
 * 依据绑定：一条值班事项挂了哪些制度条款。
 * 条款号与原句只能来自 rules/basis.yaml —— 依据表里没有的条款一律不产出。
 */

import type { BasisRef, Category, Urgency } from '../ingest/types.ts';
import type { BasisTable, Rule } from '../rules/loader.ts';
import { findRule } from '../rules/loader.ts';

export interface BasisBinding {
  basis_refs: BasisRef[];
  /** 命中规则后附带的时限阈值（分钟），供 SLA 阶段读取，代码里不另写数字 */
  sla_minutes: number | null;
  /** 命中的规则说明 */
  notes: string[];
}

function toRef(rule: Rule): BasisRef {
  return { rule_id: rule.rule_id, clause: rule.clause, quote: rule.quote };
}

/**
 * 按类别与紧急度绑定依据：
 * - 会诊 → R-P1-09（急 10 分钟 / 普通 24 小时，阈值取自依据表）
 * - 急危重 → R-P1-10（绿色通道置顶）
 */
export function bindBasis(
  table: BasisTable,
  category: Category,
  urgency: Urgency,
): BasisBinding {
  const basisRefs: BasisRef[] = [];
  const notes: string[] = [];
  let slaMinutes: number | null = null;

  if (category === '会诊') {
    const rule = findRule(table, 'R-P1-09');
    if (rule) {
      basisRefs.push(toRef(rule));
      const key = urgency === '急' ? '急' : '普通';
      const minutes = rule.sla_minutes?.[key];
      if (typeof minutes === 'number') {
        slaMinutes = minutes;
        notes.push(`${rule.rule_id} ${rule.clause}：${key}会诊首响 ${minutes} 分钟`);
      }
    }
  }

  if (urgency === '急危重') {
    const rule = findRule(table, 'R-P1-10');
    if (rule) {
      basisRefs.push(toRef(rule));
      notes.push(`${rule.rule_id} ${rule.clause}：急危重走绿色通道，队列置顶`);
    }
  }

  return { basis_refs: basisRefs, sla_minutes: slaMinutes, notes };
}
