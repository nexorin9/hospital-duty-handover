/**
 * 完整流水线（整合层）：一条命令跑完一个班次，串联
 * ingest → classify → coverage → assign → sla → handover → writeback(plan) → export。
 *
 * 设计：
 * - 值班表（roster.csv / 只读视图）缺失时按 DB_UNREACHABLE 降级：文件投递部分照常出单，
 *   派单全进待人工清单，不静默、不误推进状态。
 * - 模型网关缺环境变量时按降级路径：规则基线 + needs_human + degraded，状态停 open。
 * - 默认 dry-run：只生成 writeback-plan.json，不发真实出站请求。
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, relative, basename } from 'node:path';
import { readCsvFile } from './ingest/csv-file.ts';
import { ColumnMissingError } from './ingest/headers.ts';
import { normalizeRows } from './ingest/normalize.ts';
import { EncodingError } from './ingest/encoding.ts';
import { parseShiftDir, shiftBounds, type ShiftRef } from './shifts.ts';
import { toLocalIso } from './time.ts';
import { loadBasis } from './rules/loader.ts';
import { classifyBaseline } from './classify/baseline.ts';
import { bindBasis } from './classify/basis.ts';
import { loadThresholds } from './sla/thresholds.ts';
import { unansweredList, type UnansweredEntry } from './sla/escalate.ts';
import { evaluateCoverage } from './roster/coverage.ts';
import { loadRosterCsv, slotsForShift } from './roster/load.ts';
import { assignRequests, applyAssignments } from './assign/engine.ts';
import { buildPlan, applySignoffs } from './assign/confirm.ts';
import { deduplicate } from './assign/idempotency.ts';
import { emptyState, readState, writeState } from './state/store.ts';
import { buildEntry, handoverBasisRef } from './handover/entry.ts';
import { partitionBedside } from './handover/bedside.ts';
import { buildWritePlan, writePlanFile } from './writeback/client.ts';
import { writeCsv } from './export/csv.ts';
import { writeXlsx, type ManualItem } from './export/xlsx.ts';
import { writeBoundReport } from './export/html.ts';
import { writeRunSummary, type RunCounts } from './export/summary.ts';
import type { DutyRequest, HandoverEntry, RosterSlot } from './ingest/types.ts';

export interface PipelineOptions {
  cwd: string;
  inboxDir: string;
  outDir: string;
  /** 交班时刻（专册已耗时用），默认班次窗口结束 */
  handoverAt?: string;
}

export interface PipelineResult {
  requests: DutyRequest[];
  entries: HandoverEntry[];
  counts: RunCounts;
  artifacts: { label: string; path: string }[];
  csvText: string;
  summaryText: string;
  /** 值班表是否可用 */
  rosterAvailable: boolean;
  coverageCode: string | null;
  /** 未闭环且已超时限的请求号（置顶标红） */
  overdueNos: Set<string>;
  /** 待人工清单 */
  manual: ManualItem[];
  /** 未首响清单 */
  unanswered: UnansweredEntry[];
}

/** 运行完整流水线，产出全套导出包；返回计数与摘要供终端渲染。 */
export function runPipeline(options: PipelineOptions): PipelineResult {
  const { cwd, inboxDir, outDir } = options;
  const csvPath = join(inboxDir, 'requests.csv');
  if (!existsSync(csvPath)) throw new Error(`值班登记表不存在：${csvPath}`);
  const shift = parseShiftDir(basename(inboxDir));
  const bounds = shiftBounds(shift);
  const handoverAt = options.handoverAt ?? toLocalIso(bounds.end);

  // 1) ingest
  const parsed = readCsvFile(csvPath);
  const normalized = normalizeRows({
    header: parsed.header, rows: parsed.rows, lineNumbers: parsed.line_numbers,
    shift, sourceRefBase: relative(cwd, csvPath), ingestedVia: 'file',
  });

  // 2) classify（确定性基线；模型网关在 task 7 单测覆盖，主路径缺凭据即降级）
  const basis = loadBasis(join(cwd, 'rules', 'basis.yaml'));
  let requests: DutyRequest[] = normalized.requests.map((req) => {
    const b = classifyBaseline(req.raw_text, req.requester_dept);
    const binding = bindBasis(basis, b.category, b.urgency);
    return {
      ...req, category: b.category, urgency: b.urgency, dept_hint: b.dept_hint,
      basis_refs: binding.basis_refs,
      flags: req.requester_dept === null ? [...new Set([...req.flags, 'needs_human'])] : req.flags,
    };
  });

  // 幂等去重（同批 + state）
  const stateOnDisk = readState(outDir);
  const dedup = deduplicate(requests, stateOnDisk);
  requests = dedup.fresh;

  // 3) coverage + roster
  const rosterPath = join(inboxDir, 'roster.csv');
  let rosterAvailable = false;
  let coverageCode: string | null = null;
  let slots: RosterSlot[] = [];
  if (existsSync(rosterPath)) {
    slots = slotsForShift(loadRosterCsv(rosterPath), shift.shift.code);
    rosterAvailable = true;
    const cov = evaluateCoverage(slots, shift.shift.code, toLocalIso(new Date(bounds.start.getTime() + 60 * 60_000)));
    coverageCode = cov.blockingCode;
  } else {
    // 无值班表：文件投递部分照常出单，派单进待人工
    coverageCode = 'DB_UNREACHABLE';
  }

  // 4) assign（只在值班表可用且无阻断时派单）
  let assignments: { request_no: string; assignee: string; post: string; cursor: number }[] = [];
  let noAssignee: { request_no: string; reason: string }[] = [];
  let nextState = stateOnDisk;
  if (rosterAvailable && coverageCode === null) {
    const res = assignRequests(requests, slots, stateOnDisk);
    assignments = res.assignments;
    noAssignee = res.noAssignee;
    nextState = res.nextState;
    requests = applyAssignments(requests, res);
  } else {
    noAssignee = requests.map((r) => ({ request_no: r.request_no, reason: `值班表不可用（${coverageCode}），不自动派单` }));
  }

  // 派单确认点①：默认未签认 → 状态不落 assigned，标待确认
  const plan = buildPlan(requests, assignments, nextState);
  const signoffs: { request_no: string; signer: string; signed_at: string; action: 'confirm' | 'return' }[] = [];
  const confirmed = applySignoffs(requests, plan, signoffs, assignments);
  requests = confirmed.requests;

  // 5) sla：未首响清单（用交班时刻判定）+ 绿通
  const th = loadThresholds(basis);
  const unanswered = unansweredList(requests, th, handoverAt);
  const overdueNos = new Set(unanswered.entries.map((e) => e.request_no));

  // 6) handover：专册条目（默认未双签 → needs_human）；每条带专册共同依据 R-P1-08 供可回查
  const handoverRef = handoverBasisRef(basis);
  const entries = requests.map((r) => buildEntry(r, handoverAt, handoverRef).entry);

  // 7) writeback：默认 dry-run 计划
  const writePlan = buildWritePlan(requests);

  // 8) export：全套产物
  mkdirSync(outDir, { recursive: true });
  writeCsv(join(outDir, 'handover.csv'), [
    '请求号', '登记时间', '来源', '提出科室', '请求科室', '事项类别', '紧急度',
    '依据规则', '依据条款', '依据原句', '状态', '责任人', '幂等键', '来源引用', '取数形态', '标记',
  ], requests.map((r) => [
    r.request_no, r.raised_at, r.channel, r.requester_dept ?? '', r.dept_hint ?? '',
    r.category, r.urgency, r.basis_refs.map((b) => b.rule_id).join('/'),
    r.basis_refs.map((b) => b.clause).join(' / '), r.basis_refs.map((b) => b.quote).join(' ／ '),
    r.status, r.assignee ?? '', r.idempotency_key, r.source_ref, r.ingested_via, r.flags.join('/'),
  ]));
  writeCsv(join(outDir, 'assignments.csv'), ['请求号', '建议责任人', '岗位', '轮转序号', '签认状态'],
    plan.map((p) => [p.request_no, p.suggested_assignee, '', '', '待确认']));
  writeCsv(join(outDir, 'unanswered.csv'), ['请求号', '紧急度', '超限时长(分)', '绿通', '电话通知'],
    unanswered.entries.map((e) => [e.request_no, e.urgency, Math.round(e.overMinutes), e.greenChannel ? '是' : '否', e.phoneOnly ? '是' : '否']));
  writePlanFile(join(outDir, 'writeback-plan.json'), writePlan);
  writeCsv(join(outDir, 'assign-plan.csv'), ['请求号', '建议责任人', '依据条款', '容量占用', '签认状态'],
    plan.map((p) => [p.request_no, p.suggested_assignee, p.basis, p.capacity_used, p.confirmed ? '已签认' : '待确认']));

  const manual: ManualItem[] = [
    ...requests.filter((r) => r.flags.includes('needs_human')).map((r) => ({ request_no: r.request_no, kind: 'needs_human' as const, reason: '要素缺失或置信不足，需人工确认' })),
    ...requests.filter((r) => r.flags.includes('degraded')).map((r) => ({ request_no: r.request_no, kind: 'degraded' as const, reason: '模型不可达，采用规则基线候选' })),
    ...noAssignee.map((n) => ({ request_no: n.request_no, kind: 'no_assignee' as const, reason: n.reason })),
  ];

  const counts: RunCounts = {
    shiftLabel: `${shift.date} ${shift.shift.label}`,
    totalRequests: requests.length,
    assigned: assignments.length,
    openItems: requests.filter((r) => !['closed', 'rejected'].includes(r.status)).length,
    breached: unanswered.entries.length,
    dirtyRows: normalized.issues.length,
    recoveredRows: parsed.recovered_lines.length,
    modelDegraded: requests.filter((r) => r.flags.includes('degraded')).length,
    modelErrors: {},
    writebackOk: 0, writebackFailed: 0,
    duplicates: dedup.duplicates.length,
  };
  writeRunSummary(join(outDir, 'run-summary.md'), counts);

  const artifacts: { label: string; path: string }[] = [];
  // xlsx + html 是异步的；用同步包装（exceljs writeFile 返回 Promise）——在主入口 await
  // 这里返回同步产物列表，xlsx/html 由 cli 的 async 包装补写（见 writeAsyncArtifacts）
  const csvRows = requests.map((r) => ({
    no: r.request_no, basis: r.basis_refs.map((b) => b.rule_id).join('/'),
  }));
  const csvText = ['请求号,依据', ...csvRows.map((r) => `${r.no},${r.basis}`)].join('\n');
  const summaryText = [
    `读入 ${normalized.total_rows} 条 · 有效 ${normalized.accepted} 条 · 异常 ${normalized.issues.length + parsed.recovered_lines.length} 条`,
    `派单建议 ${assignments.length} 条（待签认）· 未闭环 ${counts.openItems} 条 · 破线 ${counts.breached} 条`,
    coverageCode ? `值班表降级：${coverageCode}（文件投递部分照常出单）` : '值班表齐备',
  ].join('\n');

  // 落 state（幂等键 + 游标）
  nextState = { ...nextState, consumedKeys: [...new Set([...nextState.consumedKeys, ...requests.map((r) => r.idempotency_key)])] };
  writeState(outDir, nextState);

  artifacts.push(
    { label: '跨班移交清单', path: relative(cwd, join(outDir, 'handover.csv')) },
    { label: '派单计划', path: relative(cwd, join(outDir, 'assign-plan.csv')) },
    { label: '未首响清单', path: relative(cwd, join(outDir, 'unanswered.csv')) },
    { label: '回写计划(dry-run)', path: relative(cwd, join(outDir, 'writeback-plan.json')) },
    { label: '运行摘要', path: relative(cwd, join(outDir, 'run-summary.md')) },
    { label: '状态', path: relative(cwd, join(outDir, 'state.json')) },
  );

  return {
    requests, entries, counts, artifacts, csvText, summaryText, rosterAvailable, coverageCode,
    overdueNos, manual, unanswered: unanswered.entries,
  };
}

/** 异步产物（xlsx / html）——由 cli 调用并等待。 */
export async function writeAsyncArtifacts(
  options: PipelineOptions,
  result: PipelineResult,
): Promise<void> {
  const { outDir } = options;
  await writeXlsx(join(outDir, '跨班移交清单.xlsx'), {
    entries: result.entries, requests: result.requests,
    overdueNos: result.overdueNos,
    shiftLabel: result.counts.shiftLabel,
  }, result.unanswered, result.manual);
  writeBoundReport(join(outDir, 'package.html'), {
    title: '跨班移交清单', shift: result.counts.shiftLabel,
    requests: result.requests, entries: result.entries,
    overdueNos: result.overdueNos,
  });
  result.artifacts.push(
    { label: '三份清单(xlsx)', path: relative(options.cwd, join(outDir, '跨班移交清单.xlsx')) },
    { label: '报告页', path: relative(options.cwd, join(outDir, 'package.html')) },
  );
}

/**
 * 从已判定的 requests 追加产出完整导出包（不重写 handover.csv）。
 * 供现有 cli 主路径在竖切产物之外补齐 xlsx / html / assignments / 回写计划 / run-summary。
 */
export async function exportBundleFromRequests(
  cwd: string,
  outDir: string,
  requests: DutyRequest[],
  opts: {
    shiftLabel: string;
    handoverAt: string;
    thresholdBasis: ReturnType<typeof loadBasis>;
    dirtyRows: number;
    recoveredRows: number;
    duplicates?: number;
  },
): Promise<{ counts: RunCounts; artifacts: string[] }> {
  mkdirSync(outDir, { recursive: true });
  const th = loadThresholds(opts.thresholdBasis);
  const unanswered = unansweredList(requests, th, opts.handoverAt);
  const overdueNos = new Set(unanswered.entries.map((e) => e.request_no));
  const handoverRef = handoverBasisRef(opts.thresholdBasis);
  const entries = requests.map((r) => buildEntry(r, opts.handoverAt, handoverRef).entry);

  // 默认无值班表替身时不派单：全部进待人工（no_assignee）
  const plan = buildPlan(requests, [], emptyState());
  const noAssignee = requests.filter((r) => !r.flags.includes('degraded'));
  writeCsv(join(outDir, 'assignments.csv'), ['请求号', '建议责任人', '签认状态'],
    plan.map((p) => [p.request_no, p.suggested_assignee, '待确认']));
  writeCsv(join(outDir, 'assign-plan.csv'), ['请求号', '建议责任人', '依据条款', '容量占用', '签认状态'],
    plan.map((p) => [p.request_no, p.suggested_assignee, p.basis, 0, '待确认']));
  writeCsv(join(outDir, 'unanswered.csv'), ['请求号', '紧急度', '超限时长(分)', '绿通', '电话通知'],
    unanswered.entries.map((e) => [e.request_no, e.urgency, Math.round(e.overMinutes), e.greenChannel ? '是' : '否', e.phoneOnly ? '是' : '否']));
  writePlanFile(join(outDir, 'writeback-plan.json'), buildWritePlan(requests));

  const manual: ManualItem[] = [
    ...requests.filter((r) => r.flags.includes('needs_human')).map((r) => ({ request_no: r.request_no, kind: 'needs_human' as const, reason: '要素缺失或置信不足' })),
    ...requests.filter((r) => r.flags.includes('degraded')).map((r) => ({ request_no: r.request_no, kind: 'degraded' as const, reason: '模型不可达' })),
    ...noAssignee.map((r) => ({ request_no: r.request_no, kind: 'no_assignee' as const, reason: '值班表未提供，待总值班指定责任人' })),
  ];

  const counts: RunCounts = {
    shiftLabel: opts.shiftLabel,
    totalRequests: requests.length,
    assigned: 0,
    openItems: requests.filter((r) => !['closed', 'rejected'].includes(r.status)).length,
    breached: unanswered.entries.length,
    dirtyRows: opts.dirtyRows,
    recoveredRows: opts.recoveredRows,
    modelDegraded: requests.filter((r) => r.flags.includes('degraded')).length,
    modelErrors: {}, writebackOk: 0, writebackFailed: 0,
    duplicates: opts.duplicates ?? 0,
  };
  writeRunSummary(join(outDir, 'run-summary.md'), counts);
  writeState(outDir, { ...emptyState(), consumedKeys: requests.map((r) => r.idempotency_key) });

  await writeXlsx(join(outDir, '跨班移交清单.xlsx'), {
    entries, requests, overdueNos, shiftLabel: opts.shiftLabel,
  }, unanswered.entries, manual);
  writeBoundReport(join(outDir, 'package.html'), {
    title: '跨班移交清单', shift: opts.shiftLabel, requests, entries, overdueNos,
  });

  return {
    counts,
    artifacts: [
      'assignments.csv', 'assign-plan.csv', 'unanswered.csv', 'writeback-plan.json',
      'run-summary.md', 'state.json', '跨班移交清单.xlsx', 'package.html',
    ],
  };
}
