/**
 * 模型调用审计（task 7）：model_calls.jsonl 每次调用追加一行，
 * 只落元数据（9 个字段），不落请求原文全文与患者明细。
 */
import { appendFileSync } from 'node:fs';

export const AUDIT_FIELDS = [
  'request_id', 'model', 'prompt_version', 'latency_ms', 'tokens_in', 'tokens_out',
  'http_status', 'error_code', 'degraded',
] as const;

export interface ModelCallAudit {
  request_id: string;
  model: string;
  prompt_version: string;
  latency_ms: number;
  tokens_in: number;
  tokens_out: number;
  http_status: number;
  error_code: string | null;
  degraded: boolean;
}

/** 只保留 AUDIT_FIELDS 白名单字段，杜绝原文/凭据混入。 */
export function toAuditLine(entry: ModelCallAudit): string {
  const safe: Record<string, unknown> = {};
  for (const key of AUDIT_FIELDS) {
    safe[key] = entry[key] as unknown;
  }
  return JSON.stringify(safe);
}

export class AuditLog {
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  append(entry: ModelCallAudit): void {
    appendFileSync(this.path, `${toAuditLine(entry)}\n`, 'utf8');
  }
}
