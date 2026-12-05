/**
 * 模型不可达降级（task 7，硬约束）
 * 模型不可达 → 该条只产出「原文 + 规则兜底候选 + 命中的候选条款」，
 * 置 degraded=true，状态停在 open，绝不进入 assigned。
 */
import type { DutyRequest } from '../ingest/types.ts';
import type { ModelVerdict } from './schema.ts';

export interface DegradeResult {
  verdict: ModelVerdict;
  degraded: true;
}

/**
 * 用规则基线结果构造降级判定：给候选分类与命中条款（来自规则表），
 * 一律 needs_human=true，状态由上游保持 open。
 */
export function degradeVerdict(input: {
  category: ModelVerdict['category'];
  urgency: ModelVerdict['urgency'];
  deptHint: string | null;
  basisRefs: ModelVerdict['basis_refs'];
  negativeSignals?: string[];
}): DegradeResult {
  return {
    degraded: true,
    verdict: {
      category: input.category,
      urgency: input.urgency,
      dept_hint: input.deptHint,
      basis_refs: input.basisRefs,
      needs_human: true,
      confidence: 0,
      reason: '模型不可达，采用规则基线候选，需人工确认；状态未推进。',
      negative_signals: input.negativeSignals ?? [],
    },
  };
}

/** 给一条请求打降级标记（不改状态）。 */
export function markDegraded(req: DutyRequest): DutyRequest {
  return req.flags.includes('degraded') ? req : { ...req, flags: [...req.flags, 'degraded'] };
}
