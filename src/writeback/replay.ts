/**
 * 回写重放与回执核对（task 33 / 31）：
 * - 重放入口：读 writeback_failed → 按幂等键重投 → 逐条更新状态；
 * - 已成功条目跳过（按幂等键与回执核对）；
 * - 回执核对：请求号 / 状态 / 签认时间三字段逐项比对，不符记差异；
 * - 终态：每条都有明确终态（已写 / 仍失败 / 需人工），不重复、不静默丢弃。
 */
import { readFileSync } from 'node:fs';
import type { WritePlanItem, WriteReceipt, WritebackOptions } from './client.ts';
import { postOne } from './client.ts';
import type { FailedEntry } from './recover.ts';

export type TerminalState = '已写' | '仍失败' | '需人工';

export interface ReceiptCheck {
  request_no: string;
  matched: boolean;
  differences: string[];
}

/** 回执核对：三字段逐项比对（请求号 / 状态 / 签认时间）。 */
export function verifyReceipt(item: WritePlanItem, receipt: WriteReceipt): ReceiptCheck {
  const differences: string[] = [];
  if (receipt.ack.request_no !== item.body.request_no) {
    differences.push(`请求号：期望 ${item.body.request_no}，实得 ${receipt.ack.request_no ?? '(缺失)'}`);
  }
  if (receipt.ack.status !== item.body.status) {
    differences.push(`状态：期望 ${item.body.status}，实得 ${receipt.ack.status ?? '(缺失)'}`);
  }
  // 签认时间：handed_over 条目必须有；其余不强求
  if (item.body.status === 'handed_over' && !receipt.ack.signed_at) {
    differences.push('签认时间：handed_over 回执缺 signed_at');
  }
  return { request_no: item.body.request_no, matched: differences.length === 0, differences };
}

export interface ReplayResult {
  states: { request_no: string; endpoint: string; terminal: TerminalState; detail: string }[];
  /** 服务端应有记录数（每条请求每端点一条，重放不增加） */
  expectedServerRecords: number;
}

/**
 * 重放失败清单：按幂等键重投（同键 → 服务端返回既有记录，不产生第二条）。
 * 成功的条目跳过；重放仍失败的保留错误码与重试次数并标仍失败。
 */
export async function replayFailed(
  failedPath: string,
  plan: WritePlanItem[],
  options: WritebackOptions,
): Promise<ReplayResult> {
  const failed = JSON.parse(readFileSync(failedPath, 'utf8')) as { items: FailedEntry[] };
  const planByKey = new Map(plan.map((i) => [`${i.idempotency_key}|${i.endpoint}`, i]));
  const states: ReplayResult['states'] = [];
  let successCount = 0;
  let failCount = 0;

  for (const f of failed.items) {
    const item = planByKey.get(`${f.idempotency_key}|${f.endpoint}`);
    if (!item) {
      states.push({ request_no: f.request_no, endpoint: f.endpoint, terminal: '需人工', detail: '回写计划中无对应条目' });
      failCount += 1;
      continue;
    }
    const receipt = await postOne(item, options);
    if (receipt.ok) {
      const check = verifyReceipt(item, receipt);
      states.push({
        request_no: f.request_no, endpoint: f.endpoint,
        terminal: check.matched ? '已写' : '需人工',
        detail: check.matched ? '重放成功且回执核对一致' : `回执不符：${check.differences.join('；')}`,
      });
      successCount += 1;
    } else {
      states.push({
        request_no: f.request_no, endpoint: f.endpoint, terminal: '仍失败',
        detail: `${receipt.error_code}（重试 ${f.retries} 次）：${receipt.digest}`,
      });
      failCount += 1;
    }
  }
  void successCount;
  void failCount;
  return {
    states,
    // 每条计划条目在服务端只有一条记录（幂等键保证重放不产生第二条）
    expectedServerRecords: plan.length,
  };
}
