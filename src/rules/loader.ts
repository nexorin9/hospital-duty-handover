/**
 * 制度依据表装载：读 rules/basis.yaml，取出条款号与原句。
 * 依据表是判定结果的唯一条款来源——代码里不允许另写一份条款文本。
 */

import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

export interface Rule {
  rule_id: string;
  source_file: string;
  doc_no: string;
  clause: string;
  quote: string;
  operator: string;
  effective: string;
  /** 规则附带的阈值（如 R-P1-09 的首响时限），只能来自依据表，不许代码里另写数字 */
  sla_minutes?: Record<string, number>;
}

export interface BasisTable {
  basis_version: string;
  rules: Rule[];
}

export class BasisLoadError extends Error {
  readonly code = 'BASIS_INVALID';
  constructor(message: string) {
    super(message);
    this.name = 'BasisLoadError';
  }
}

/** 读依据表；表结构不合法直接报错（不静默忽略缺字段的规则）。 */
export function loadBasis(path: string): BasisTable {
  const raw = readFileSync(path, 'utf8');
  const doc = parse(raw) as { basis_version?: string; rules?: unknown };
  if (!doc || !Array.isArray(doc.rules) || doc.rules.length === 0) {
    throw new BasisLoadError(`依据表 ${path} 缺少 rules 列表`);
  }
  const rules: Rule[] = [];
  for (const [i, item] of doc.rules.entries()) {
    const r = item as Partial<Rule>;
    for (const field of ['rule_id', 'source_file', 'doc_no', 'clause', 'quote', 'operator'] as const) {
      if (!r[field] || String(r[field]).trim() === '') {
        throw new BasisLoadError(`依据表 ${path} 第 ${i + 1} 条缺少字段 ${field}`);
      }
    }
    rules.push({
      rule_id: r.rule_id as string,
      source_file: r.source_file as string,
      doc_no: r.doc_no as string,
      clause: r.clause as string,
      quote: (r.quote as string).replace(/\s+/g, ' ').trim(),
      operator: r.operator as string,
      effective: r.effective ?? '',
      ...(r.sla_minutes ? { sla_minutes: r.sla_minutes } : {}),
    });
  }
  return { basis_version: doc.basis_version ?? 'unknown', rules };
}

/** 按 rule_id 取规则；取不到返回 null（不臆造条款）。 */
export function findRule(table: BasisTable, ruleId: string): Rule | null {
  return table.rules.find((r) => r.rule_id === ruleId) ?? null;
}
