/**
 * HIS 出站写客户端（task 11）：真实协议出站，Bearer 凭据从环境变量读，
 * 头带 Idempotency-Key，body 字段按 spec.md §6 规范。默认 dry-run：
 * 不带 --confirm-writeback 只生成 writeback-plan.json，出站请求计数为 0。
 *
 * 两个端点（真实外发路径）：
 *   POST {his_base_url}/api/v1/duty-requests    值班请求登记
 *   POST {his_base_url}/api/v1/duty-handovers   跨班移交与双签留痕
 *
 * 替身（fetcher）只在 tests/ 注入；生产路径用全局 fetch 直连真实端点。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { idempotencyKey } from '../ingest/normalize.ts';
import type { DutyRequest, BasisRef } from '../ingest/types.ts';

export interface WritebackBody {
  request_no: string;
  duty_group: string;
  requester_dept: string | null;
  category: string;
  urgency: string;
  text: string;
  raised_at: string;
  assignee: string | null;
  status: string;
  handover_from: string | null;
  handover_to: string | null;
  basis_refs: BasisRef[];
}

export type WriteEndpoint = 'duty-requests' | 'duty-handovers';

export interface WritePlanItem {
  endpoint: WriteEndpoint;
  path: string;
  idempotency_key: string;
  body: WritebackBody;
}

export interface WriteReceipt {
  request_no: string;
  endpoint: WriteEndpoint;
  http_status: number;
  /** 回执三字段：请求号 / 状态 / 签认时间 */
  ack: { request_no: string | null; status: string | null; signed_at: string | null };
  ok: boolean;
  error_code: string | null;
  digest: string;
}

export interface HttpResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}

export type WriteFetcher = (url: string, init: RequestInit) => Promise<HttpResponse>;

export interface WritebackOptions {
  hisBaseUrl: string;
  hisApiToken: string;
  confirm: boolean;
  fetcher?: WriteFetcher;
  timeoutMs?: number;
  /** 最大重试次数（≤2），退避用 */
  maxRetries?: number;
  /** 退避基数毫秒 */
  backoffBaseMs?: number;
}

/** 由 DutyRequest 生成规范 body（字段与 spec.md §6 逐项一致）。 */
export function buildWritebackBody(req: DutyRequest, dutyGroup = '总值班'): WritebackBody {
  return {
    request_no: req.request_no,
    duty_group: dutyGroup,
    requester_dept: req.requester_dept,
    category: req.category,
    urgency: req.urgency,
    text: req.raw_text,
    raised_at: req.raised_at,
    assignee: req.assignee,
    status: req.status,
    handover_from: req.handover_from,
    handover_to: req.handover_to,
    basis_refs: req.basis_refs,
  };
}

/** 生成回写计划（dry-run 输出）：两个端点各一条。 */
export function buildWritePlan(requests: DutyRequest[]): WritePlanItem[] {
  const items: WritePlanItem[] = [];
  for (const req of requests) {
    const key = req.idempotency_key || idempotencyKey(req.request_no, req.channel, req.raised_at);
    items.push({
      endpoint: 'duty-requests', path: '/api/v1/duty-requests', idempotency_key: key,
      body: buildWritebackBody(req),
    });
    if (req.status === 'handed_over' || req.handover_from || req.handover_to) {
      items.push({
        endpoint: 'duty-handovers', path: '/api/v1/duty-handovers', idempotency_key: key,
        body: buildWritebackBody(req),
      });
    }
  }
  return items;
}

/** 落盘回写计划（dry-run 路径，不发请求）。 */
export function writePlanFile(path: string, items: WritePlanItem[]): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ dry_run: true, count: items.length, items }, null, 2)}\n`, 'utf8');
}

function digestOf(value: unknown): string {
  const text = JSON.stringify(value ?? {});
  return text.replace(/\s+/g, ' ').slice(0, 200);
}

/** 真实 fetch 出站：Bearer + Idempotency-Key + JSON body；带超时。 */
async function realWriteFetcher(timeoutMs: number): Promise<WriteFetcher> {
  return (url, init) =>
    fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
      .then((r) => r as unknown as HttpResponse);
}

/**
 * 执行一个端点的写请求。返回 WriteReceipt（含回执三字段），失败不静默。
 * confirm=false 时调用方不应调此函数（由 executePlan 保证 dry-run 计数为 0）。
 */
export async function postOne(
  item: WritePlanItem,
  options: WritebackOptions,
): Promise<WriteReceipt> {
  if (!options.confirm) {
    throw new Error('未开启 --confirm-writeback，禁止真实出站');
  }
  if (!options.hisBaseUrl || !options.hisApiToken) {
    return {
      request_no: item.body.request_no, endpoint: item.endpoint, http_status: 0,
      ack: { request_no: null, status: null, signed_at: null },
      ok: false, error_code: 'CREDENTIAL_MISSING', digest: '缺少 HIS_BASE_URL / HIS_API_TOKEN',
    };
  }
  const fetcher = options.fetcher ?? await realWriteFetcher(options.timeoutMs ?? 15_000);
  const url = `${options.hisBaseUrl.replace(/\/+$/, '')}${item.path}`;
  try {
    const res = await fetcher(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${options.hisApiToken}`,
        'Idempotency-Key': item.idempotency_key,
      },
      body: JSON.stringify(item.body),
    });
    const payload = await res.json().catch(() => ({}));
    const data = (payload as { data?: Record<string, unknown> }).data ?? (payload as Record<string, unknown>);
    const ack = {
      request_no: (data.request_no as string) ?? null,
      status: (data.status as string) ?? null,
      signed_at: (data.signed_at as string) ?? null,
    };
    if (!res.ok) {
      return {
        request_no: item.body.request_no, endpoint: item.endpoint, http_status: res.status,
        ack, ok: false, error_code: res.status >= 500 ? 'HTTP_5XX' : 'HTTP_4XX',
        digest: digestOf(data),
      };
    }
    return {
      request_no: item.body.request_no, endpoint: item.endpoint, http_status: res.status,
      ack, ok: true, error_code: null, digest: digestOf(data),
    };
  } catch (err) {
    return {
      request_no: item.body.request_no, endpoint: item.endpoint, http_status: 0,
      ack: { request_no: null, status: null, signed_at: null },
      ok: false,
      error_code: /timeout|abort/i.test((err as Error).message) ? 'HTTP_TIMEOUT' : 'HTTP_UNREACHABLE',
      digest: (err as Error).message.slice(0, 200),
    };
  }
}

/** 执行整个回写计划（仅在 confirm=true 时才有出站请求）。 */
export async function executePlan(
  items: WritePlanItem[],
  options: WritebackOptions,
): Promise<WriteReceipt[]> {
  const receipts: WriteReceipt[] = [];
  for (const item of items) {
    receipts.push(await postOne(item, options));
  }
  return receipts;
}
