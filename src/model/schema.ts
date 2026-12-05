/**
 * 判定 JSON Schema（结构化输出契约，task 7）
 *
 * response_format: { type: json_schema } 约束模型只输出这些字段；
 * 再用 zod 二次校验，模型输出不符合契约即 SCHEMA_INVALID，不解析自由文本。
 * 字段与 spec.md §4 一致；basis_refs 的 rule_id 还必须能在依据表命中（在 engine 层做）。
 */
import { z } from 'zod';

export const ModelBasisRefSchema = z.object({
  rule_id: z.string(),
  clause: z.string(),
  quote: z.string(),
});

export const ModelVerdictSchema = z.object({
  category: z.enum(['会诊', '抢救', '转运', '物资', '非诊疗事务', '无法判定']),
  urgency: z.enum(['急', '急危重', '普通', '无法判定']),
  dept_hint: z.string().nullable(),
  basis_refs: z.array(ModelBasisRefSchema),
  needs_human: z.boolean(),
  confidence: z.number().min(0).max(1),
  reason: z.string(),
  negative_signals: z.array(z.string()),
});

export type ModelVerdict = z.infer<typeof ModelVerdictSchema>;

/** 给模型的 JSON Schema（OpenAI-compatible response_format.json_schema.schema）。 */
export const VERDICT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['category', 'urgency', 'dept_hint', 'basis_refs', 'needs_human', 'confidence', 'reason', 'negative_signals'],
  properties: {
    category: { type: 'string', enum: ['会诊', '抢救', '转运', '物资', '非诊疗事务', '无法判定'] },
    urgency: { type: 'string', enum: ['急', '急危重', '普通', '无法判定'] },
    dept_hint: { type: ['string', 'null'] },
    basis_refs: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['rule_id', 'clause', 'quote'],
        properties: {
          rule_id: { type: 'string' },
          clause: { type: 'string' },
          quote: { type: 'string' },
        },
      },
    },
    needs_human: { type: 'boolean' },
    confidence: { type: 'number', minimum: 0, maximum: 1 },
    reason: { type: 'string' },
    negative_signals: { type: 'array', items: { type: 'string' } },
  },
} as const;

export const PROMPT_VERSION = 'v1-2026-11-18';

/** 系统提示词：只给制度条款清单，不允许模型生成条款文本。 */
export function systemPrompt(ruleCatalog: { rule_id: string; clause: string; quote: string }[]): string {
  const lines = ruleCatalog.map((r) => `- ${r.rule_id} ${r.clause}：${r.quote}`).join('\n');
  return [
    '你是医院总值班受理助手。从值班登记原文抽取结构化判定，只输出符合给定 JSON Schema 的对象。',
    '规则：',
    '- 类别与紧急度从原文语义判断；否定结构（如「主任在台下手术」）须记入 negative_signals。',
    '- basis_refs 只能从下列制度条款中选择，rule_id/clause/quote 必须与条款清单逐字一致，不得生成清单外的条款。',
    '- 判不出科室或紧急度时 dept_hint 填 null、urgency 填「无法判定」，并置 needs_human=true。',
    '- 置信度 confidence 低于 0.6 一律 needs_human=true。',
    '- 不输出诊断或治疗建议，不输出患者可识别信息。',
    '制度条款清单：',
    lines,
  ].join('\n');
}
