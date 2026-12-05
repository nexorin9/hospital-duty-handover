/**
 * 判定内核（task 21）：调 ModelGateway 取结构化结果 → 与规则基线合流 →
 * 依据绑定（越界条款拒绝）→ 低置信拒答。
 *
 * 分工：模型给分类 / 紧急度 / 科室 / 多依据归并；规则基线给硬过滤（值班表在岗、
 * 否定结构）与不可达兜底；依据条款只能来自 rules/basis.yaml，模型给的条款号
 * 不在依据表里 → 丢弃该条 + 记 violation + needs_human。
 */
import type { BasisRef, DutyRequest } from '../ingest/types.ts';
import type { BasisTable } from '../rules/loader.ts';
import { classifyBaseline, type BaselineVerdict } from './baseline.ts';
import { bindBasis } from './basis.ts';
import type { ModelGateway, ClassifyCall } from '../model/gateway.ts';

/** 低置信阈值：制度未定义，属于产品保守取值（进 pending 的经验推断，不挂条款）。 */
export const CONFIDENCE_THRESHOLD = 0.6;

export interface Violation {
  request_no: string;
  rule_id: string;
  reason: string;
}

export interface ClassifyOutcome {
  request: DutyRequest;
  /** 被拒的越界条款明细 */
  violations: Violation[];
  /** 是否走了模型不可达降级 */
  degraded: boolean;
  /** 模型错误码 */
  modelErrorCode: string | null;
  baseline: BaselineVerdict;
}

export interface ClassifyInput {
  gateway: ModelGateway | null;
  basis: BasisTable;
  request: DutyRequest;
}

/** 依据表里的合法 rule_id 集合。 */
export function legalRuleIds(basis: BasisTable): Set<string> {
  return new Set(basis.rules.map((r) => r.rule_id));
}

/**
 * 越界条款拒绝 + 依据归并：
 * 只保留能在依据表命中的条款，且用依据表里的 clause/quote 覆盖模型给的文本
 * （模型只指认条款号，条款文本永远来自依据表）。
 */
export function bindVerifiedBasis(
  basis: BasisTable,
  modelRefs: BasisRef[],
  category: DutyRequest['category'],
  urgency: DutyRequest['urgency'],
  requestNo: string,
): { basisRefs: BasisRef[]; violations: Violation[] } {
  const legal = legalRuleIds(basis);
  const accepted: BasisRef[] = [];
  const violations: Violation[] = [];
  const seen = new Set<string>();

  for (const ref of modelRefs) {
    if (!legal.has(ref.rule_id)) {
      violations.push({ request_no: requestNo, rule_id: ref.rule_id, reason: '模型返回表外条款号，已丢弃' });
      continue;
    }
    const rule = basis.rules.find((r) => r.rule_id === ref.rule_id)!;
    if (!seen.has(rule.rule_id)) {
      accepted.push({ rule_id: rule.rule_id, clause: rule.clause, quote: rule.quote });
      seen.add(rule.rule_id);
    }
  }

  // 规则基线保证的条款也必须挂上（模型漏挂时补齐）：会诊→R-P1-09，急危重→R-P1-10
  const ruleBacked = bindBasis(basis, category, urgency);
  for (const ref of ruleBacked.basis_refs) {
    if (!seen.has(ref.rule_id)) {
      accepted.push(ref);
      seen.add(ref.rule_id);
    }
  }
  return { basisRefs: accepted, violations };
}

/** 判定一条请求。 */
export async function classifyRequest(input: ClassifyInput): Promise<ClassifyOutcome> {
  const { request, basis } = input;
  const baseline = classifyBaseline(request.raw_text, request.requester_dept);

  // 无网关或显式不用模型：走规则基线兜底（degraded）
  if (!input.gateway) {
    const bound = bindBasis(basis, baseline.category, baseline.urgency);
    return {
      request: {
        ...request,
        category: baseline.category, urgency: baseline.urgency, dept_hint: baseline.dept_hint,
        basis_refs: bound.basis_refs, flags: uniq([...request.flags, 'needs_human', 'degraded']),
      },
      violations: [], degraded: true, modelErrorCode: 'MODEL_UNREACHABLE', baseline,
    };
  }

  const call: ClassifyCall = {
    requestId: request.request_no,
    rawText: request.raw_text,
    ruleCatalog: basis.rules.map((r) => ({ rule_id: r.rule_id, clause: r.clause, quote: r.quote })),
    fallback: {
      category: baseline.category, urgency: baseline.urgency, deptHint: baseline.dept_hint,
      basisRefs: bindBasis(basis, baseline.category, baseline.urgency).basis_refs,
      negativeSignals: [],
    },
  };
  const result = await input.gateway.classify(call);

  // 合流：分类/紧急度优先取模型候选；否定结构由规则基线硬过滤覆盖
  let category = result.verdict.category;
  let urgency = result.verdict.urgency;
  let deptHint = result.verdict.dept_hint ?? baseline.dept_hint;
  const negativeSignals = [...result.verdict.negative_signals, ...baseline.hits.filter((h) => h.startsWith('科室:'))];

  // 否定结构（模型给出 negative_signals 或规则命中「在台下手术」）→ 该人不参与派单，
  // 紧急度保守降为 needs_human，不自动派单（在岗过滤在 roster/assign 层再兜一次）。
  const hasNegation = negativeSignals.some((s) => /手术|离岗|不在|取消|台下/.test(s));

  const { basisRefs, violations } = bindVerifiedBasis(
    basis, result.verdict.basis_refs, category, urgency, request.request_no,
  );

  const flags = new Set(request.flags);
  if (result.degraded) flags.add('degraded');
  if (violations.length > 0) flags.add('needs_human');
  if (result.verdict.needs_human || result.verdict.confidence < CONFIDENCE_THRESHOLD || hasNegation) {
    flags.add('needs_human');
  }

  return {
    request: {
      ...request,
      category, urgency, dept_hint: deptHint, basis_refs: basisRefs, flags: uniq([...flags]),
    },
    violations, degraded: result.degraded, modelErrorCode: result.errorCode, baseline,
  };
}

function uniq(xs: string[]): string[] {
  return [...new Set(xs)];
}
