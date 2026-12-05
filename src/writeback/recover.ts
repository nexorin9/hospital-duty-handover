/**
 * 回写幂等键、超时再探与退避（task 29）：写失败不静默丢弃。
 * - 幂等键随写请求下发，重投返回既有记录且不产生第二条；
 * - 超时用同一幂等键再探一次（判断服务端是否已落库）；
 * - 5xx 指数退避 ≤2 次后进 writeback_failed 清单。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { WritePlanItem, WriteReceipt, WritebackOptions } from './client.ts';
import { postOne } from './client.ts';

export interface FailedEntry {
  request_no: string;
  endpoint: string;
  error_code: string;
  retries: number;
  last_digest: string;
  idempotency_key: string;
}

export interface RecoverResult {
  receipts: WriteReceipt[];
  failed: FailedEntry[];
  /** 出站请求总次数（dry-run 应为 0） */
  outboundCount: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 带恢复的写：超时再探一次（同幂等键），5xx 指数退避 ≤2 次。
 * 注意：再探/重试都用同一个 idempotency_key，服务端据此保证不产生第二条。
 */
export async function writeWithRecovery(
  items: WritePlanItem[],
  options: WritebackOptions,
): Promise<RecoverResult> {
  const receipts: WriteReceipt[] = [];
  const failed: FailedEntry[] = [];
  let outbound = 0;
  const maxRetries = Math.min(options.maxRetries ?? 2, 2);
  const baseMs = options.backoffBaseMs ?? 100;

  for (const item of items) {
    if (!options.confirm) {
      // dry-run：不发出站请求
      continue;
    }
    let receipt: WriteReceipt | null = null;
    let retries = 0;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      outbound += 1;
      receipt = await postOne(item, options);
      if (receipt.ok) break;

      if (receipt.error_code === 'HTTP_TIMEOUT') {
        // 超时用同一幂等键再探一次（不增加重试计数上限）
        outbound += 1;
        receipt = await postOne(item, options);
        retries += 1;
        if (receipt.ok) break;
      }
      if (receipt.error_code === 'HTTP_5XX' && attempt < maxRetries) {
        retries += 1;
        await sleep(Math.min(baseMs * 2 ** attempt, 1000));
        continue;
      }
      break;
    }
    if (receipt) receipts.push(receipt);
    if (receipt && !receipt.ok) {
      failed.push({
        request_no: item.body.request_no,
        endpoint: item.endpoint,
        error_code: receipt.error_code ?? 'UNKNOWN',
        retries,
        last_digest: receipt.digest,
        idempotency_key: item.idempotency_key,
      });
    }
  }
  return { receipts, failed, outboundCount: outbound };
}

/** 落盘 writeback_failed 清单（逐条带错误码与重试次数，不静默丢弃）。 */
export function writeFailedList(path: string, failed: FailedEntry[]): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ count: failed.length, items: failed }, null, 2)}\n`, 'utf8');
}
