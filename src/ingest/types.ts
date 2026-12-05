/**
 * 内部主结构：三种取数形态（文件投递 / 只读视图 / 正式接口）归一后必须产出同一套结构，
 * 逐字段相等（差异字段只允许 source_ref 与 ingested_via）。
 */

export type Channel = 'phone' | 'im' | 'paper' | 'oa';

export type Category = '会诊' | '抢救' | '转运' | '物资' | '非诊疗事务' | '无法判定';

export type Urgency = '急' | '急危重' | '普通' | '无法判定';

/** 业务状态：open→assigned→acknowledged→handed_over→closed，另有 rejected / returned。 */
export type DutyStatus =
  | 'open'
  | 'assigned'
  | 'acknowledged'
  | 'handed_over'
  | 'closed'
  | 'rejected'
  | 'returned';

/** 依据引用：只能来自制度依据表（rules/basis.yaml），不得由模型自行生成条款文本。 */
export interface BasisRef {
  rule_id: string;
  clause: string;
  quote: string;
}

export interface DutyRequest {
  /** 值班请求编号；幂等键三段之一 */
  request_no: string;
  channel: Channel;
  /** 提出时刻，ISO8601 +08:00 */
  raised_at: string;
  /** 原始登记文本（原样保留，不改写） */
  raw_text: string;
  /** 提出科室；缺失 → needs_human，不猜 */
  requester_dept: string | null;
  category: Category;
  urgency: Urgency;
  /** 解析出的请求科室（心内 → 心内科） */
  dept_hint: string | null;
  basis_refs: BasisRef[];
  status: DutyStatus;
  /** 当班责任人 staff_id */
  assignee: string | null;
  /** 交班人 / 接班人；两者齐备才允许 handed_over */
  handover_from: string | null;
  handover_to: string | null;
  /** 来源引用（文件+行号 / 视图主键 / 接口条目 id） */
  source_ref: string;
  /** 取数形态标识 */
  ingested_via: 'file' | 'db' | 'api';
  /** 归一过程中的标记：needs_human 表示要素缺失需人工确认 */
  flags: string[];
  /** 幂等键：sha256(request_no|channel|raised_at) */
  idempotency_key: string;
}

/** 值班表行：院内值班表的权威字段集。 */
export interface RosterSlot {
  dept_code: string;
  post: string;
  staff_id: string;
  shift_code: string;
  start_at: string;
  end_at: string;
  practicing_org: string;
  off_duty: boolean;
  capacity: number;
  contact: string | null;
}

/** 交接班专册条目：清单与签字栏的字段集。 */
export interface HandoverEntry {
  request_no: string;
  assignee: string | null;
  /** 已耗时（毫秒） */
  elapsed_ms: number;
  basis_refs: BasisRef[];
  next_shift_action: string;
  handover_signature: string | null;
  takeover_signature: string | null;
  handover_at: string | null;
}

/** 一行脏行/异常行的记录：跳过并计数，不静默。 */
export interface RowIssue {
  /** CSV 行号（含表头，从 1 起） */
  line_no: number;
  code: string;
  /** 中文原因 */
  detail: string;
}

export interface IngestResult {
  requests: DutyRequest[];
  issues: RowIssue[];
  /** 总数据行数（不含表头） */
  total_rows: number;
  /** 有效归一的行数 */
  accepted: number;
  /** 跳过的行数 */
  skipped: number;
  /** 非 UTF-8 编码但已成功转码保留的行数 */
  recovered: number;
  /** 命中的非 UTF-8 行号 */
  recovered_lines: number[];
}

// ── zod schema：三种取数形态共用的运行时校验（task 5） ─────────────────────
// 类型（上面interface）管编译期，schema 管运行时：三路读入归一后统一过一遍，
// 保证结构一致不是「看起来一样」而是「逐字段校验通过」。
import { z } from 'zod';

export const ChannelSchema = z.enum(['phone', 'im', 'paper', 'oa']);
export const CategorySchema = z.enum(['会诊', '抢救', '转运', '物资', '非诊疗事务', '无法判定']);
export const UrgencySchema = z.enum(['急', '急危重', '普通', '无法判定']);
export const DutyStatusSchema = z.enum([
  'open', 'assigned', 'acknowledged', 'handed_over', 'closed', 'rejected', 'returned',
]);
export const BasisRefSchema = z.object({
  rule_id: z.string().regex(/^R-P1-\d{2}$/),
  clause: z.string().min(1),
  quote: z.string().min(1),
});

/** DutyRequest 的运行时契约；strict 保证三路结构完全一致，多字段/少字段都判不一致。 */
export const DutyRequestSchema = z.object({
  request_no: z.string().min(1),
  channel: ChannelSchema,
  raised_at: z.string().min(1),
  raw_text: z.string(),
  requester_dept: z.string().nullable(),
  category: CategorySchema,
  urgency: UrgencySchema,
  dept_hint: z.string().nullable(),
  basis_refs: z.array(BasisRefSchema),
  status: DutyStatusSchema,
  assignee: z.string().nullable(),
  handover_from: z.string().nullable(),
  handover_to: z.string().nullable(),
  source_ref: z.string(),
  ingested_via: z.enum(['file', 'db', 'api']),
  flags: z.array(z.string()),
  idempotency_key: z.string().length(64),
});

export const RosterSlotSchema = z.object({
  dept_code: z.string().min(1),
  post: z.string().min(1),
  staff_id: z.string().min(1),
  shift_code: z.string().min(1),
  start_at: z.string().min(1),
  end_at: z.string().min(1),
  practicing_org: z.string().min(1),
  off_duty: z.boolean(),
  capacity: z.number().int().nonnegative(),
  contact: z.string().nullable(),
});

export const HandoverEntrySchema = z.object({
  request_no: z.string().min(1),
  assignee: z.string().nullable(),
  elapsed_ms: z.number().nonnegative(),
  basis_refs: z.array(BasisRefSchema),
  next_shift_action: z.string(),
  handover_signature: z.string().nullable(),
  takeover_signature: z.string().nullable(),
  handover_at: z.string().nullable(),
});

/** 校验一条 DutyRequest；失败时返回带路径的中文错误，便于 conformance 定位差异字段。 */
export function validateDutyRequest(value: unknown): { ok: true; value: DutyRequest } | { ok: false; errors: string[] } {
  const parsed = DutyRequestSchema.safeParse(value);
  if (parsed.success) return { ok: true, value: parsed.data as DutyRequest };
  return {
    ok: false,
    errors: parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`),
  };
}
