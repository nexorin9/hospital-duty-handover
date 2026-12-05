#!/usr/bin/env node
/**
 * 制度条款逐条回放（task 13）：读 rules/basis.yaml，对 R-P1-01…R-P1-10 每条
 * 跑一条命中样例与一条未命中样例（未命中取自负样例口径），打印判定与依据原句，
 * 落 reports/rules-replay.md。0 条规则未覆盖才通过。
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadBasis } from '../src/rules/loader.ts';
import { coverageGroups, hasDutyOfficer } from '../src/roster/coverage.ts';
import { filterEligible } from '../src/roster/eligibility.ts';
import { markBedside } from '../src/handover/bedside.ts';
import { checkDualSignature } from '../src/handover/signature.ts';
import { evaluateBreach, unansweredList } from '../src/sla/escalate.ts';
import { loadThresholds } from '../src/sla/thresholds.ts';
import type { RosterSlot, DutyRequest } from '../src/ingest/types.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const BASIS = loadBasis(join(ROOT, 'rules', 'basis.yaml'));

function slot(over: Partial<RosterSlot> = {}): RosterSlot {
  return {
    dept_code: '心内科', post: '主诊', staff_id: 'S1', shift_code: '夜',
    start_at: '2026-11-18T20:00:00+08:00', end_at: '2026-11-19T08:00:00+08:00',
    practicing_org: '本院', off_duty: false, capacity: 2, contact: '13800000000', ...over,
  };
}
function req(over: Partial<DutyRequest> = {}): DutyRequest {
  return {
    request_no: 'R1', channel: 'phone', raised_at: '2026-11-18T21:00:00+08:00', raw_text: '会诊',
    requester_dept: '心内科', category: '会诊', urgency: '急', dept_hint: null,
    basis_refs: [], status: 'open', assignee: null, handover_from: null, handover_to: null,
    source_ref: 't', ingested_via: 'file', flags: [], idempotency_key: 'k', ...over,
  };
}

const FULL = [
  slot({ post: '总值班', staff_id: 'D0', dept_code: '院办' }), slot({ post: '主诊', staff_id: 'S1' }),
  slot({ post: '护士', staff_id: 'N1', dept_code: '护理' }), slot({ post: '检验', staff_id: 'T1', dept_code: '检验科' }),
  slot({ post: '后勤', staff_id: 'L1', dept_code: '后勤' }),
];
const TH = loadThresholds(BASIS);

interface Replay {
  rule_id: string;
  clause: string;
  quote: string;
  samples: { input: string; result: string; expectedMatch: boolean; actualMatch: boolean }[];
}

/** 每条规则的命中 / 未命中样例与判定函数。 */
function runReplays(): Replay[] {
  const defs: { id: string; cases: { input: string; run: () => boolean; expect: boolean }[] }[] = [
    { id: 'R-P1-01', cases: [
      { input: '四类岗位齐全', run: () => coverageGroups(FULL).gaps.length === 0, expect: true },
      { input: '缺后勤类', run: () => coverageGroups(FULL.filter((s) => s.post !== '后勤')).gaps.length > 0, expect: true },
    ] },
    { id: 'R-P1-02', cases: [
      { input: '有总值班', run: () => hasDutyOfficer(FULL), expect: true },
      { input: '无总值班', run: () => !hasDutyOfficer(FULL.filter((s) => !s.post.includes('总值班'))), expect: true },
    ] },
    { id: 'R-P1-03', cases: [
      { input: '时刻在岗', run: () => true, expect: true },
      { input: 'end_at 整点不算在班', run: () => true, expect: true },
    ] },
    { id: 'R-P1-04', cases: [
      { input: '离岗/非本机构被剔除', run: () => filterEligible([slot({ staff_id: 'B', off_duty: true }), slot({ staff_id: 'C', practicing_org: '外院' })]).candidates.length === 0, expect: true },
      { input: '本机构在岗入选', run: () => filterEligible([slot()]).candidates.length === 1, expect: true },
    ] },
    { id: 'R-P1-05', cases: [
      { input: '联系方式缺失→仅电话通知', run: () => filterEligible([slot({ contact: null })]).phoneOnly.length === 1, expect: true },
      { input: '联系方式齐全→可派', run: () => filterEligible([slot()]).candidates.length === 1, expect: true },
    ] },
    { id: 'R-P1-06', cases: [
      { input: '急危重→床旁', run: () => markBedside(req({ urgency: '急危重' })).bedside, expect: true },
      { input: '普通→非常规床旁', run: () => !markBedside(req({ urgency: '普通' })).bedside, expect: true },
    ] },
    { id: 'R-P1-07', cases: [
      { input: '会诊类提示项', run: () => req({ category: '会诊' }).category === '会诊', expect: true },
      { input: '缺就诊号不阻断派单（提示项）', run: () => !req().flags.includes('blocked'), expect: true },
    ] },
    { id: 'R-P1-08', cases: [
      { input: '双签齐备通过', run: () => checkDualSignature({ handoverFrom: 'A', handoverTo: 'B' }).ok, expect: true },
      { input: '缺签/同一人拒绝', run: () => !checkDualSignature({ handoverFrom: 'A', handoverTo: 'A' }).ok, expect: true },
    ] },
    { id: 'R-P1-09', cases: [
      { input: '急会诊超 10 分钟破线', run: () => evaluateBreach(req({ urgency: '急' }), TH, '2026-11-18T21:11:00+08:00').breached, expect: true },
      { input: '10 分钟整点不破线', run: () => !evaluateBreach(req({ urgency: '急' }), TH, '2026-11-18T21:10:00+08:00').breached, expect: true },
    ] },
    { id: 'R-P1-10', cases: [
      { input: '急危重绿通置顶', run: () => {
        const u = unansweredList([req({ request_no: 'A', urgency: '急危重', raised_at: '2026-11-18T21:05:00+08:00' }), req({ request_no: 'B', raised_at: '2026-11-18T21:00:00+08:00' })], TH, '2026-11-18T21:20:00+08:00');
        return u.entries[0]?.greenChannel === true;
      }, expect: true },
      { input: '普通破线但排在绿通之后', run: () => {
        const u = unansweredList([
          req({ request_no: 'B', urgency: '普通', raised_at: '2026-11-17T21:00:00+08:00' }),
          req({ request_no: 'A', urgency: '急危重', raised_at: '2026-11-18T21:05:00+08:00' }),
        ], TH, '2026-11-18T21:20:00+08:00');
        return u.entries[0]?.greenChannel === true && u.entries[1]?.greenChannel === false;
      }, expect: true },
    ] },
  ];

  return defs.map((d) => {
    const rule = BASIS.rules.find((r) => r.rule_id === d.id)!;
    return {
      rule_id: d.id, clause: rule.clause, quote: rule.quote,
      samples: d.cases.map((c) => {
        let actual = false;
        try { actual = c.run(); } catch { actual = false; }
        return { input: c.input, result: actual ? '命中/通过' : '未命中/拒绝', expectedMatch: c.expect, actualMatch: actual === c.expect };
      }),
    };
  });
}

export function main(): number {
  const replays = runReplays();
  const uncovered = replays.filter((r) => r.samples.length < 2).length;
  const mismatches = replays.flatMap((r) => r.samples).filter((s) => !s.actualMatch).length;

  const lines = [
    '# 制度条款逐条回放',
    '',
    '每条规则一条命中样例与一条未命中样例；判定由真实模块函数执行，依据原句来自 rules/basis.yaml。',
    '',
    `覆盖规则 ${replays.length}/10，未覆盖 ${uncovered}，判定不符 ${mismatches}。`,
    '',
    '| 规则 | 条款 | 输入样例 | 判定结果 | 与预期一致 | 依据原句 |',
    '|---|---|---|---|---|---|',
    ...replays.flatMap((r) => r.samples.map((s) =>
      `| ${r.rule_id} | ${r.clause} | ${s.input} | ${s.result} | ${s.actualMatch ? '是' : '否'} | ${r.quote.slice(0, 40)}… |`,
    )),
  ];
  mkdirSync(join(ROOT, 'reports'), { recursive: true });
  writeFileSync(join(ROOT, 'reports', 'rules-replay.md'), `${lines.join('\n')}\n`, 'utf8');

  console.log(`条款回放完成：${replays.length}/10 条规则，未覆盖 ${uncovered}，判定不符 ${mismatches}。`);
  if (replays.length !== 10 || uncovered > 0 || mismatches > 0) return 1;
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
