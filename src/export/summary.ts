/**
 * 运行摘要与结构化日志（task 36）：
 * - run-summary.md：本班请求数 / 派单数 / 未闭环数 / 破线数 / 脏行数 / 模型降级次数与错误码 /
 *   回写成功与失败数；每个计数都能在对应产物里对上。
 * - 结构化运行日志（JSONL）：每条请求的处理流水（ingest→classify→assign→sla→handover→export）
 *   带 request_id 与各段耗时。
 */
import { appendFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface RunCounts {
  shiftLabel: string;
  totalRequests: number;
  assigned: number;
  openItems: number;
  breached: number;
  dirtyRows: number;
  recoveredRows: number;
  modelDegraded: number;
  modelErrors: Record<string, number>;
  writebackOk: number;
  writebackFailed: number;
  duplicates: number;
}

export function renderRunSummary(c: RunCounts): string {
  const errorText = Object.entries(c.modelErrors)
    .map(([code, n]) => `${code}×${n}`)
    .join(' / ') || '无';
  return [
    `# 运行摘要 · ${c.shiftLabel}`,
    '',
    '本摘要由批处理自动生成；每个计数均可在同目录导出清单中逐项核对。',
    '',
    '| 指标 | 数量 | 对应产物 |',
    '|---|---|---|',
    `| 本班请求数 | ${c.totalRequests} | handover.csv 数据行 |`,
    `| 派单数 | ${c.assigned} | assignments.csv / 已签认条目 |`,
    `| 未闭环数 | ${c.openItems} | 跨班移交清单.xlsx |`,
    `| 破线数 | ${c.breached} | 未首响清单.xlsx |`,
    `| 脏行数（跳过） | ${c.dirtyRows} | handover-summary.txt 跳过行清单 |`,
    `| 转码保留行数 | ${c.recoveredRows} | handover-summary.txt |`,
    `| 重复投递跳过 | ${c.duplicates} | run-summary / 幂等计数 |`,
    `| 模型降级次数 | ${c.modelDegraded} | model_calls.jsonl（degraded=true） |`,
    `| 回写成功 / 失败 | ${c.writebackOk} / ${c.writebackFailed} | writeback_failed.json / 回执 |`,
    '',
    `模型错误码分布：${errorText}`,
    '',
    '口径：未闭环 = 状态不在 closed / rejected；破线 = 超过依据表时限未首响；降级条目一律 needs_human 且状态不推进。',
  ].join('\n');
}

export function writeRunSummary(path: string, c: RunCounts): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${renderRunSummary(c)}\n`, 'utf8');
}

/** 处理流水的一段耗时。 */
export interface StageTiming {
  stage: 'ingest' | 'classify' | 'assign' | 'sla' | 'handover' | 'export';
  latency_ms: number;
}

export interface RunLogEntry {
  request_id: string;
  stages: StageTiming[];
  at: string;
}

/** 追加一行结构化日志（JSONL），每行含 request_id 与分段耗时。 */
export class RunLogger {
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
    mkdirSync(dirname(path), { recursive: true });
  }

  append(entry: RunLogEntry): void {
    appendFileSync(this.path, `${JSON.stringify(entry)}\n`, 'utf8');
  }
}
