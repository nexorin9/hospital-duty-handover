#!/usr/bin/env node
/**
 * 总值班受理交接系统 —— 命令行入口。
 *
 *   node src/cli.ts handover --inbox inbox/2026-11-18-夜 --out out/2026-11-18-夜
 *
 * 一条命令跑完一个班次：读值班登记 → 归一 → 制度判定与依据绑定 → 落可核对产物 → 终端摘要。
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { readCsvFile } from './ingest/csv-file.ts';
import { ColumnMissingError } from './ingest/headers.ts';
import { normalizeRows } from './ingest/normalize.ts';
import { EncodingError } from './ingest/encoding.ts';
import { parseShiftDir, shiftBounds, type ShiftRef } from './shifts.ts';
import { toLocalIso } from './time.ts';
import { loadBasis } from './rules/loader.ts';
import { classifyBaseline } from './classify/baseline.ts';
import { bindBasis } from './classify/basis.ts';
import { renderRunSummary } from './export/terminal.ts';
import { writeCsv } from './export/csv.ts';
import { exportBundleFromRequests } from './pipeline.ts';
import type { DutyRequest } from './ingest/types.ts';

interface Args {
  command: string;
  inbox?: string;
  out?: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { command: argv[0] ?? 'help' };
  for (let i = 1; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === '--inbox' && value) {
      args.inbox = value;
      i += 1;
    } else if (flag === '--out' && value) {
      args.out = value;
      i += 1;
    }
  }
  return args;
}

const USAGE = `总值班受理交接系统

用法：
  node src/cli.ts handover --inbox <班次目录> --out <输出目录>

示例：
  node src/cli.ts handover --inbox inbox/2026-11-18-夜 --out out/2026-11-18-夜
`;

const HANDOVER_CSV_HEADER = [
  '请求号',
  '登记时间',
  '来源',
  '提出科室',
  '请求科室',
  '事项类别',
  '紧急度',
  '依据规则',
  '依据条款',
  '依据原句',
  '状态',
  '幂等键',
  '来源引用',
  '取数形态',
  '标记',
];

async function runHandover(args: Args): Promise<number> {
  const cwd = process.cwd();
  const inboxDir = resolve(cwd, args.inbox ?? '');
  const outDir = resolve(cwd, args.out ?? join('out', basename(inboxDir)));

  if (!args.inbox) {
    console.error('缺少 --inbox 参数（值班登记班次目录）');
    return 2;
  }
  if (!existsSync(inboxDir)) {
    console.error(`值班登记目录不存在：${inboxDir}`);
    return 2;
  }

  const csvPath = join(inboxDir, 'requests.csv');
  if (!existsSync(csvPath)) {
    console.error(`值班登记表不存在：${csvPath}`);
    return 2;
  }

  let shift: ShiftRef;
  try {
    shift = parseShiftDir(basename(inboxDir));
  } catch (err) {
    console.error(`班次目录名无法解析：${(err as Error).message}`);
    return 2;
  }

  let parsed;
  try {
    parsed = readCsvFile(csvPath);
  } catch (err) {
    if (err instanceof EncodingError) {
      console.error(`[ENC_UNKNOWN] ${err.message}`);
      return 3;
    }
    throw err;
  }

  let normalized;
  try {
    normalized = normalizeRows({
      header: parsed.header,
      rows: parsed.rows,
      lineNumbers: parsed.line_numbers,
      shift,
      sourceRefBase: relative(cwd, csvPath),
      ingestedVia: 'file',
    });
  } catch (err) {
    if (err instanceof ColumnMissingError) {
      console.error(`[${err.code}] ${err.message}`);
      return 3;
    }
    throw err;
  }

  // 制度判定与依据绑定
  const basis = loadBasis(resolve(cwd, 'rules/basis.yaml'));
  const requests: DutyRequest[] = normalized.requests.map((req) => {
    const baseline = classifyBaseline(req.raw_text, req.requester_dept);
    const binding = bindBasis(basis, baseline.category, baseline.urgency);
    return {
      ...req,
      category: baseline.category,
      urgency: baseline.urgency,
      dept_hint: baseline.dept_hint,
      basis_refs: binding.basis_refs,
    };
  });

  // 产物：跨班移交清单（CSV）
  mkdirSync(outDir, { recursive: true });
  const handoverCsv = join(outDir, 'handover.csv');
  writeCsv(
    handoverCsv,
    HANDOVER_CSV_HEADER,
    requests.map((req) => [
      req.request_no,
      req.raised_at,
      req.channel,
      req.requester_dept ?? '',
      req.dept_hint ?? '',
      req.category,
      req.urgency,
      req.basis_refs.map((b) => b.rule_id).join('/'),
      req.basis_refs.map((b) => b.clause).join(' / '),
      req.basis_refs.map((b) => b.quote).join(' ／ '),
      req.status,
      req.idempotency_key,
      req.source_ref,
      req.ingested_via,
      req.flags.join('/'),
    ]),
  );

  // 依据命中统计
  const hitMap = new Map<string, { clause: string; count: number }>();
  for (const req of requests) {
    for (const ref of req.basis_refs) {
      const cur = hitMap.get(ref.rule_id) ?? { clause: ref.clause, count: 0 };
      cur.count += 1;
      hitMap.set(ref.rule_id, cur);
    }
  }
  const basisHits = [...hitMap.entries()].map(([rule_id, v]) => ({
    rule_id,
    clause: v.clause,
    count: v.count,
  }));

  const bounds = shiftBounds(shift);

  // 在竖切产物之外，补齐完整导出包（xlsx / 报告页 / 派单计划 / 回写计划 / 运行摘要）
  const bundle = await exportBundleFromRequests(cwd, outDir, requests, {
    shiftLabel: `${shift.date} ${shift.shift.label}`,
    handoverAt: toLocalIso(bounds.end),
    thresholdBasis: basis,
    dirtyRows: normalized.issues.length,
    recoveredRows: parsed.recovered_lines.length,
  });

  const encodingText =
    parsed.recovered_lines.length > 0
      ? `混编 UTF-8 + GB18030（第 ${parsed.recovered_lines.join('、')} 行为 GB18030）`
      : parsed.encoding;
  const summaryText = renderRunSummary({
    shiftLabel: `${shift.date} ${shift.shift.label}`,
    windowText: `${toLocalIso(bounds.start)} ~ ${toLocalIso(bounds.end)}`,
    sourceText: `${relative(cwd, csvPath)}（${encodingText}）`,
    totalRows: normalized.total_rows,
    accepted: normalized.accepted,
    skipped: normalized.skipped,
    recovered: parsed.recovered_lines.length,
    recoveredLines: parsed.recovered_lines,
    issues: normalized.issues,
    requests,
    basisHits,
    artifacts: [
      { label: '跨班移交清单', path: relative(cwd, handoverCsv) },
      { label: '本次运行摘要', path: relative(cwd, join(outDir, 'handover-summary.txt')) },
      ...bundle.artifacts.map((name) => ({ label: name.replace(/\.(csv|json|md|html|xlsx)$/, ''), path: relative(cwd, join(outDir, name)) })),
    ],
  });

  writeFileSync(join(outDir, 'handover-summary.txt'), `${summaryText}\n`, 'utf8');
  console.log(summaryText);

  if (normalized.accepted === 0) {
    console.error('\n没有归一出任何有效值班事项，请检查投递目录与表头。');
    return 4;
  }
  return 0;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  switch (args.command) {
    case 'handover':
      return await runHandover(args);
    case 'help':
    case '--help':
    case '-h':
      console.log(USAGE);
      return 0;
    default:
      console.error(`未知子命令：${args.command}\n`);
      console.error(USAGE);
      return 2;
  }
}

main().then((code) => { process.exitCode = code; }).catch((err) => {
  console.error(`[错误] ${(err as Error).message}`);
  process.exitCode = 1;
});
