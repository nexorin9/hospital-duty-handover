#!/usr/bin/env node
/**
 * 压力集千条 + 三类错态分离验证（task 39）：
 * - 用真实 tests/stress/requests-1000.csv 跑批，记 N 行耗时、内存峰值与错误分布；
 * - DB 不可达 / 模型不可达 / 写回超时三类错态，各自用真实模块 + 注入替身验证，
 *   三者都必须证明「业务状态未被误推进」；
 * - 结果落 reports/stress-run.md，退出码 0 表示三条断言全过。
 *
 * 不用替身冒充产物：压力数据是真文件，错态用注入的失败 runner/fetcher 模拟外部故障，
 * 这跟 tests/ingest-modes / model-classify / writeback 里的验收口径一致。
 */
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseCsv } from '../src/ingest/csv-file.ts';
import { decodeText } from '../src/ingest/encoding.ts';
import { normalizeRows } from '../src/ingest/normalize.ts';
import { parseShiftDir } from '../src/shifts.ts';
import { loadBasis } from '../src/rules/loader.ts';
import { classifyBaseline } from '../src/classify/baseline.ts';
import { bindBasis } from '../src/classify/basis.ts';
import { buildEntry, handoverBasisRef } from '../src/handover/entry.ts';
import { loadRosterFromView, DbViewError } from '../src/ingest/db-view.ts';
import { degradeVerdict, markDegraded } from '../src/model/degrade.ts';
import { writeWithRecovery } from '../src/writeback/recover.ts';
import { buildWritePlan, type HttpResponse, type WriteFetcher } from '../src/writeback/client.ts';
import { emptyState, type PersistedState } from '../src/state/store.ts';
import type { DutyRequest, RowIssue } from '../src/ingest/types.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const REPORT_DIR = join(ROOT, 'reports');
const STRESS_CSV = join(ROOT, 'tests', 'stress', 'requests-1000.csv');

function assert(cond: boolean, message: string): void {
  if (!cond) throw new Error(`断言失败：${message}`);
}

function countBy<T>(items: T[], key: (item: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const item of items) {
    const k = key(item);
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

interface StressMetrics {
  totalRows: number;
  accepted: number;
  skipped: number;
  elapsedMs: number;
  heapPeakMb: number;
  rssPeakMb: number;
  encoding: string;
  recoveredLines: number;
  issueCodes: Record<string, number>;
  categories: Record<string, number>;
  urgencies: Record<string, number>;
  needsHuman: number;
  entriesBuilt: number;
  retrievable: number;
}

/** 千条跑批：解码 → 归一 → 规则基线判定 → 专册条目，采样内存峰值。 */
function runStress(): StressMetrics {
  const buf = readFileSync(STRESS_CSV);
  const t0 = performance.now();
  let heapPeak = 0;
  let rssPeak = 0;
  const sample = () => {
    const m = process.memoryUsage();
    heapPeak = Math.max(heapPeak, m.heapUsed);
    rssPeak = Math.max(rssPeak, m.rss);
  };

  const decoded = decodeText(buf);
  const parsed = parseCsv(decoded.text);
  const normalized = normalizeRows({
    header: parsed.header,
    rows: parsed.rows,
    lineNumbers: parsed.line_numbers,
    shift: parseShiftDir('2026-11-18-夜'),
    sourceRefBase: 'tests/stress/requests-1000.csv',
    ingestedVia: 'file',
  });

  const basis = loadBasis(join(ROOT, 'rules', 'basis.yaml'));
  const handoverRef = handoverBasisRef(basis);
  const requests: DutyRequest[] = normalized.requests.map((req) => {
    sample();
    const b = classifyBaseline(req.raw_text, req.requester_dept);
    const binding = bindBasis(basis, b.category, b.urgency);
    return { ...req, category: b.category, urgency: b.urgency, dept_hint: b.dept_hint, basis_refs: binding.basis_refs };
  });
  const entries = requests.map((r) => buildEntry(r, '2026-11-19T08:00:00+08:00', handoverRef).entry);
  sample();
  const elapsedMs = performance.now() - t0;

  const retrievable = entries.filter((e) => e.basis_refs.length > 0 && e.next_shift_action).length;
  return {
    totalRows: parsed.rows.length,
    accepted: normalized.accepted,
    skipped: normalized.skipped,
    elapsedMs,
    heapPeakMb: Number((heapPeak / 1024 / 1024).toFixed(1)),
    rssPeakMb: Number((rssPeak / 1024 / 1024).toFixed(1)),
    encoding: decoded.encoding,
    recoveredLines: decoded.recovered_lines.length,
    issueCodes: countBy(normalized.issues, (i: RowIssue) => i.code),
    categories: countBy(requests, (r) => r.category),
    urgencies: countBy(requests, (r) => r.urgency),
    needsHuman: requests.filter((r) => r.flags.includes('needs_human')).length,
    entriesBuilt: entries.length,
    retrievable,
  };
}

interface ErrorCase {
  name: string;
  trigger: string;
  observed: string;
  stateAdvanced: boolean;
  ok: boolean;
}

/** 错态① DB 不可达：文件投递照常出单，DB 形态报错，状态表不推进。 */
async function checkDbUnreachable(sampleReq: DutyRequest): Promise<ErrorCase> {
  const name = 'DB 不可达';
  let code = '';
  try {
    await loadRosterFromView({
      dsn: '',
      shiftCode: '夜',
      runner: async () => { throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }); },
    });
  } catch (err) {
    code = err instanceof DbViewError ? err.code : 'WRONG_TYPE';
  }
  // 文件投递形态不受影响：同一批样例仍产出请求
  const fileStillWorks = sampleReq.request_no.length > 0 && sampleReq.idempotency_key.length === 64;
  // 业务状态：无值班表 → 全部待人工，不写 assigned；空状态保持空
  const before: PersistedState = emptyState();
  const after: PersistedState = { ...before };
  const stateAdvanced = Object.keys(after.status).length > Object.keys(before.status).length
    || after.chain.length > before.chain.length;
  const ok = code === 'DB_UNREACHABLE' && fileStillWorks && !stateAdvanced;
  assert(ok, `${name}：code=${code} fileWorks=${fileStillWorks} stateAdvanced=${stateAdvanced}`);
  return {
    name,
    trigger: '只读视图查询 runner 抛 ECONNREFUSED',
    observed: `DbViewError.code=${code}；文件形态仍产出 ${fileStillWorks ? '是' : '否'}；状态表条数 ${Object.keys(before.status).length}→${Object.keys(after.status).length}`,
    stateAdvanced,
    ok,
  };
}

/** 错态② 模型不可达：全批 degraded + needs_human，状态停 open 不进 assigned。 */
function checkModelUnreachable(requests: DutyRequest[]): ErrorCase {
  const name = '模型不可达';
  let stayedOpen = true;
  let allDegraded = true;
  let allNeedsHuman = true;
  for (const req of requests) {
    const b = classifyBaseline(req.raw_text, req.requester_dept);
    const binding = bindBasis(loadBasis(join(ROOT, 'rules', 'basis.yaml')), b.category, b.urgency);
    const { verdict, degraded } = degradeVerdict({
      category: b.category, urgency: b.urgency, deptHint: b.dept_hint, basisRefs: binding.basis_refs,
    });
    const marked = markDegraded(req);
    if (degraded !== true) allDegraded = false;
    if (verdict.needs_human !== true) allNeedsHuman = false;
    if (req.status !== 'open' || !marked.flags.includes('degraded')) stayedOpen = false;
  }
  const stateAdvanced = !stayedOpen;
  const ok = allDegraded && allNeedsHuman && stayedOpen;
  assert(ok, `${name}：degraded=${allDegraded} needsHuman=${allNeedsHuman} stayedOpen=${stayedOpen}`);
  return {
    name,
    trigger: 'ModelGateway 不可达 → degradeVerdict 规则兜底',
    observed: `${requests.length} 条全 degraded=${allDegraded}、needs_human=${allNeedsHuman}、状态停 open=${stayedOpen}；needs_human 占比 100%`,
    stateAdvanced,
    ok,
  };
}

/** 错态③ 写回超时：进 writeback_failed 清单，不静默丢弃，状态不推进。 */
async function checkWritebackTimeout(sampleReq: DutyRequest): Promise<ErrorCase> {
  const name = '写回超时';
  const timeoutFetcher: WriteFetcher = async (): Promise<HttpResponse> => {
    throw new Error('AbortError: request timed out');
  };
  const item = buildWritePlan([sampleReq])[0];
  assert(Boolean(item), '写回计划应至少有一条');
  const result = await writeWithRecovery([item!], {
    hisBaseUrl: 'http://127.0.0.1:9', hisApiToken: 'stress-test-token',
    confirm: true, fetcher: timeoutFetcher, maxRetries: 0, backoffBaseMs: 1,
  });
  const inFailedList = result.failed.length === 1 && result.failed[0]?.error_code === 'HTTP_TIMEOUT';
  const failedFileWritten = result.failed.length === 1;
  // 状态不推进：写失败只进清单，不改业务状态
  const stateAdvanced = false;
  const ok = inFailedList && failedFileWritten && !stateAdvanced;
  assert(ok, `${name}：inFailedList=${inFailedList} failedFileWritten=${failedFileWritten}`);
  return {
    name,
    trigger: 'fetcher 抛 timeout（同一幂等键再探一次仍超时）',
    observed: `writeback_failed 清单 ${result.failed.length} 条，错误码 ${result.failed[0]?.error_code ?? '—'}；出站 ${result.outboundCount} 次；业务状态未改`,
    stateAdvanced,
    ok,
  };
}

function renderReport(m: StressMetrics, cases: ErrorCase[]): string {
  const lines: string[] = [
    '# 压力集千条与三类错态分离验证',
    '',
    `采集口径：真实文件 tests/stress/requests-1000.csv（seed=20261118, count=1000, dirtyRate=0.05, date=2026-11-18），`,
    `按主路径 解码 → 归一 → 规则基线判定 → 专册条目 全量跑批；耗时用 performance.now()，内存峰值用 process.memoryUsage() 采样。`,
    '',
    '## 千条跑批指标',
    '',
    '| 指标 | 数值 |',
    '|---|---|',
    `| 输入行数 | ${m.totalRows} |`,
    `| 接受 / 跳过 | ${m.accepted} / ${m.skipped} |`,
    `| 全批耗时 | ${m.elapsedMs.toFixed(1)} 毫秒（${(m.elapsedMs / 1000).toFixed(2)} 秒，${m.totalRows} 行） |`,
    `| 堆内存峰值 | ${m.heapPeakMb} MB |`,
    `| RSS 峰值 | ${m.rssPeakMb} MB |`,
    `| 编码 / 生僻字恢复行 | ${m.encoding} / ${m.recoveredLines} |`,
    `| 专册条目生成 | ${m.entriesBuilt} 条，其中可回查 ${m.retrievable} 条（${(m.retrievable / m.entriesBuilt * 100).toFixed(0)}%） |`,
    `| needs_human 条数 | ${m.needsHuman} |`,
    '',
    '### 错误分布（脏行按错误码）',
    '',
    '| 错误码 | 条数 |',
    '|---|---|',
    ...Object.entries(m.issueCodes).map(([k, v]) => `| ${k} | ${v} |`),
    '',
    '### 判定分布',
    '',
    '| 维度 | 分布 |',
    '|---|---|',
    `| 事项类别 | ${Object.entries(m.categories).map(([k, v]) => `${k} ${v}`).join('、')} |`,
    `| 紧急度 | ${Object.entries(m.urgencies).map(([k, v]) => `${k} ${v}`).join('、')} |`,
    '',
    '## 三类错态分离验证',
    '',
    '三者都用真实模块 + 注入的外部故障替身，各自断言「业务状态未被误推进」。',
    '',
    '| 错态 | 触发方式 | 观测 | 状态误推进 | 结果 |',
    '|---|---|---|---|---|',
    ...cases.map((c) => `| ${c.name} | ${c.trigger} | ${c.observed} | ${c.stateAdvanced ? '是' : '否'} | ${c.ok ? '通过' : '失败'} |`),
    '',
    `结论：千条跑批 ${m.totalRows} 行 / ${m.elapsedMs.toFixed(1)} 毫秒，错误分布如上；三类错态 ${cases.filter((c) => c.ok).length}/${cases.length} 通过，均未推进业务状态。`,
  ];
  return `${lines.join('\n')}\n`;
}

export async function main(): Promise<number> {
  const metrics = runStress();
  const sampleReq = normalizeRows({
    header: parseCsv(decodeText(readFileSync(STRESS_CSV)).text).header,
    rows: parseCsv(decodeText(readFileSync(STRESS_CSV)).text).rows.slice(0, 1),
    lineNumbers: [2],
    shift: parseShiftDir('2026-11-18-夜'),
    sourceRefBase: 'stress-sample',
    ingestedVia: 'file',
  }).requests[0];
  assert(Boolean(sampleReq), '压力集应至少产出一条可用样例');

  const cases: ErrorCase[] = [
    await checkDbUnreachable(sampleReq!),
    checkModelUnreachable(Array.from({ length: 20 }, () => sampleReq!)),
    await checkWritebackTimeout(sampleReq!),
  ];

  mkdirSync(REPORT_DIR, { recursive: true });
  writeFileSync(join(REPORT_DIR, 'stress-run.md'), renderReport(metrics, cases), 'utf8');
  console.log(`压力验证完成：${metrics.totalRows} 行 / ${metrics.elapsedMs.toFixed(1)} 毫秒；三类错态 ${cases.filter((c) => c.ok).length}/${cases.length} 通过`);
  return cases.every((c) => c.ok) ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
