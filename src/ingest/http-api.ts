/**
 * 取数形态③：正式接口 OA 值班登记读。
 * GET {oa_base_url}/api/v1/duty-requests?shift={shift_code}，Bearer $OA_API_TOKEN。
 *
 * 失败路径：HTTP_TIMEOUT / HTTP_4XX（透传错误码与错误体摘要，摘要限长且不含凭据）/
 * HTTP_5XX（指数退避不超过 2 次）；单条缺字段进 INVALID_ROW，不整批失败。
 * 真实 fetch 走全局 fetch；测试通过注入 fetcher 替身（替身只在 tests/）。
 */
import type { DutyRequest, RowIssue } from './types.ts';
import { idempotencyKey } from './normalize.ts';

export type HttpErrorCode = 'HTTP_TIMEOUT' | 'HTTP_4XX' | 'HTTP_5XX';

export class HttpApiError extends Error {
  readonly code: HttpErrorCode;
  readonly status: number;
  readonly bodyDigest: string;
  constructor(code: HttpErrorCode, status: number, message: string, bodyDigest = '') {
    super(message);
    this.name = 'HttpApiError';
    this.code = code;
    this.status = status;
    this.bodyDigest = bodyDigest;
  }
}

export interface FetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export type Fetcher = (url: string, init: RequestInit) => Promise<FetchResponse>;

export interface HttpApiOptions {
  baseUrl: string;
  apiToken: string;
  shiftCode: string;
  timeoutMs?: number;
  maxRetries?: number;
  fetcher?: Fetcher;
  now?: () => number;
}

/** 错误体摘要：截取前 200 字，去掉可能的 token 字段，避免凭据落到日志。 */
export function bodyDigest(text: string): string {
  const scrubbed = text
    .replace(/(token|api[_-]?key|authorization|password|secret)["'\s:=]+[^,\s}"']+/gi, '$1:[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim();
  return scrubbed.slice(0, 200);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 带超时的 fetch（真实路径用 AbortSignal.timeout）。 */
async function realFetch(url: string, init: RequestInit): Promise<FetchResponse> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  return res as unknown as FetchResponse;
}

/** 单条 OA 响应项映射到 DutyRequest；字段不齐返回 null（由调用方记 INVALID_ROW）。 */
export function mapOaItem(
  item: Record<string, unknown>,
  index: number,
): { request: DutyRequest } | { code: 'INVALID_ROW'; detail: string } {
  const need = ['request_no', 'channel', 'raised_at', 'raw_text'] as const;
  const missing = need.filter((k) => item[k] === undefined || item[k] === null || item[k] === '');
  if (missing.length > 0) {
    return { code: 'INVALID_ROW', detail: `第 ${index + 1} 条缺字段：${missing.join('、')}` };
  }
  const requestNo = String(item.request_no);
  const channel = String(item.channel) as DutyRequest['channel'];
  const raisedAt = String(item.raised_at);
  return {
    request: {
      request_no: requestNo,
      channel,
      raised_at: raisedAt,
      raw_text: String(item.raw_text),
      requester_dept: item.requester_dept ? String(item.requester_dept) : null,
      category: (item.category as DutyRequest['category']) ?? '无法判定',
      urgency: (item.urgency as DutyRequest['urgency']) ?? '无法判定',
      dept_hint: item.dept_hint ? String(item.dept_hint) : null,
      basis_refs: Array.isArray(item.basis_refs) ? (item.basis_refs as DutyRequest['basis_refs']) : [],
      status: (item.status as DutyRequest['status']) ?? 'open',
      assignee: item.assignee ? String(item.assignee) : null,
      handover_from: item.handover_from ? String(item.handover_from) : null,
      handover_to: item.handover_to ? String(item.handover_to) : null,
      source_ref: `oa-request:${item.id ?? index + 1}`,
      ingested_via: 'api',
      flags: Array.isArray(item.flags) ? (item.flags as string[]) : [],
      idempotency_key: idempotencyKey(requestNo, channel, raisedAt),
    },
  };
}

export interface HttpReadResult {
  requests: DutyRequest[];
  issues: RowIssue[];
  /** 部分成功计数：总条数 / 有效 / INVALID_ROW */
  counts: { total: number; accepted: number; invalid: number };
}

/** 读 OA 值班登记；5xx 退避 ≤2 次后仍失败才抛 HTTP_5XX。 */
export async function readDutyRequests(options: HttpApiOptions): Promise<HttpReadResult> {
  const base = options.baseUrl.replace(/\/+$/, '');
  if (!base) throw new HttpApiError('HTTP_4XX', 0, '缺少 $OA_BASE_URL');
  const url = `${base}/api/v1/duty-requests?shift=${encodeURIComponent(options.shiftCode)}`;
  const fetcher = options.fetcher ?? realFetch;
  const maxRetries = Math.min(options.maxRetries ?? 2, 2);
  const doFetch = () =>
    fetcher(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${options.apiToken}`,
        Accept: 'application/json',
      },
    });

  let res: FetchResponse;
  try {
    res = await doFetch();
    // 5xx 指数退避（间隔可配，测试时注入 now/sleep 不影响）
    for (let attempt = 1; !res.ok && res.status >= 500 && attempt <= maxRetries; attempt += 1) {
      await sleep(Math.min(100 * 2 ** (attempt - 1), 400));
      res = await doFetch();
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'TimeoutError') {
      throw new HttpApiError('HTTP_TIMEOUT', 0, 'OA 接口请求超时');
    }
    if (/timeout|abort/i.test((err as Error).message ?? '')) {
      throw new HttpApiError('HTTP_TIMEOUT', 0, 'OA 接口请求超时');
    }
    throw new HttpApiError('HTTP_4XX', 0, `OA 接口网络错误：${(err as Error).message}`);
  }

  if (!res.ok) {
    let body = '';
    try { body = bodyDigest(JSON.stringify(await res.json())); } catch { /* 摘要失败不阻断 */ }
    if (res.status >= 500) {
      throw new HttpApiError('HTTP_5XX', res.status, `OA 接口 5xx（退避耗尽）`, body);
    }
    throw new HttpApiError('HTTP_4XX', res.status, `OA 接口返回 ${res.status}`, body);
  }

  const payload = (await res.json()) as { data?: unknown } | unknown[];
  const items: unknown[] = Array.isArray(payload)
    ? payload
    : Array.isArray((payload as { data?: unknown }).data)
      ? ((payload as { data: unknown[] }).data)
      : [];
  const requests: DutyRequest[] = [];
  const issues: RowIssue[] = [];
  let invalid = 0;
  items.forEach((raw, i) => {
    const mapped = mapOaItem(raw as Record<string, unknown>, i);
    if ('request' in mapped) {
      requests.push(mapped.request);
    } else {
      invalid += 1;
      issues.push({ line_no: i + 1, code: mapped.code, detail: mapped.detail });
    }
  });
  return {
    requests,
    issues,
    counts: { total: items.length, accepted: requests.length, invalid },
  };
}
