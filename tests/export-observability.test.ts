/**
 * 导出渲染与可观测性（task 12/34/35/36/40）
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import type { DutyRequest, HandoverEntry } from '../src/ingest/types.ts';
import { writeXlsx, type HandoverExportInput } from '../src/export/xlsx.ts';
import { renderStatusTable, renderThreeStates } from '../src/export/terminal.ts';
import { stripAnsi } from '../src/ui/tokens.ts';
import { renderBoundReport } from '../src/export/html.ts';
import { renderRunSummary, type RunCounts } from '../src/export/summary.ts';
import { allCodes, findCode, ERROR_CODES } from '../src/errors/codes.ts';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

function req(no: string, over: Partial<DutyRequest> = {}): DutyRequest {
  return {
    request_no: no, channel: 'phone', raised_at: '2026-11-18T21:00:00+08:00', raw_text: '心内科会诊申请',
    requester_dept: '心内科', category: '会诊', urgency: '急', dept_hint: '心内科',
    basis_refs: [{ rule_id: 'R-P1-09', clause: '三(2)-2', quote: '急会诊10分钟内到位' }], status: 'assigned',
    assignee: 'S1', handover_from: 'A', handover_to: 'B',
    source_ref: 't', ingested_via: 'file', flags: [], idempotency_key: 'k', ...over,
  };
}

function entry(no: string): HandoverEntry {
  return {
    request_no: no, assignee: 'S1', elapsed_ms: 30 * 60_000,
    basis_refs: [{ rule_id: 'R-P1-09', clause: '三(2)-2', quote: '急会诊10分钟内到位' }],
    next_shift_action: '跟进闭环', handover_signature: 'A', takeover_signature: 'B',
    handover_at: '2026-11-19T08:00:00+08:00',
  };
}

test('xlsx 三份清单：冻结表头 + 自动筛选 + 打印区域，读回校验', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xlsx-'));
  const p = join(dir, 'handover.xlsx');
  const input: HandoverExportInput = {
    entries: [entry('R1')], requests: [req('R1')], overdueNos: new Set(['R1']), shiftLabel: '夜班',
  };
  await writeXlsx(p, input, [{ request_no: 'R1', urgency: '急', overMinutes: 5, greenChannel: false, phoneOnly: false }],
    [{ request_no: 'R1', kind: 'degraded', reason: '模型不可达' }]);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(p);
  assert.deepEqual(wb.worksheets.map((s) => s.name), ['跨班移交清单', '未首响清单', '待人工清单']);
  const s = wb.worksheets[0]!;
  assert.equal(s.getCell('A1').value, '请求号');
  assert.ok(s.views[0]?.state === 'frozen' && s.views[0]?.ySplit === 1, '冻结首行');
  assert.ok(s.autoFilter, '自动筛选存在');
  assert.ok(s.getRow(2).getCell(1).fill, '置顶标红有填充');
});

test('终端语义色表格：超时限置顶、绿通文字标记、可去色', () => {
  const out = renderStatusTable([
    { request_no: 'R1', urgency: '普通', status: 'assigned', overdue: false, greenChannel: false },
    { request_no: 'R2', urgency: '急危重', status: 'assigned', overdue: false, greenChannel: true },
    { request_no: 'R3', urgency: '急', status: 'assigned', overdue: true, greenChannel: false },
  ]);
  const lines = stripAnsi(out).split('\n');
  assert.ok(lines[0]!.startsWith('R3'), '超时限置顶');
  assert.match(lines[1]!, /绿通/);
  assert.equal(stripAnsi(out).includes('\u001b'), false, '去色后无 ANSI');
});

test('终端三态：空 / 错 / 加载各有可读文案与重跑命令', () => {
  assert.match(renderThreeStates('empty'), /下一步/);
  const err = renderThreeStates('error', { reason: 'DB_UNREACHABLE', action: '检查DSN' });
  assert.match(stripAnsi(err), /DB_UNREACHABLE/);
  assert.match(stripAnsi(err), /重跑/);
  assert.match(renderThreeStates('loading'), /跑批/);
});

test('报告页数据绑定：超时限置顶、依据可展开、空态', () => {
  const html = renderBoundReport({
    requests: [req('R1', { urgency: '普通' }), req('R2', { urgency: '急危重' })],
    entries: [entry('R1'), entry('R2')], overdueNos: new Set(['R2']),
  });
  const r1 = html.indexOf('R1'), r2 = html.indexOf('R2');
  assert.ok(r2 < r1, '超时限 R2 排在 R1 前');
  assert.match(html, /basis-toggle/);
  assert.match(html, /急会诊10分钟内到位/);
  assert.match(html, /@media|prefers-reduced-motion|@media print/);
  const empty = renderBoundReport({ requests: [], entries: [], overdueNos: new Set() });
  assert.match(empty, /本班没有未闭环事项/);
});

test('run-summary 计数与产物口径', () => {
  const md = renderRunSummary({
    shiftLabel: '夜班', totalRequests: 13, assigned: 10, openItems: 3, breached: 2,
    dirtyRows: 2, recoveredRows: 1, modelDegraded: 1, modelErrors: { HTTP_TIMEOUT: 1 },
    writebackOk: 10, writebackFailed: 0, duplicates: 0,
  });
  assert.match(md, /本班请求数 \| 13/);
  assert.match(md, /派单数 \| 10/);
  assert.match(md, /HTTP_TIMEOUT×1/);
  assert.match(md, /对应产物/);
});

test('错误码字典覆盖被抛出的码（无孤儿）且带中文含义/处置', () => {
  const codes = allCodes();
  for (const must of ['ENC_UNKNOWN', 'COLUMN_MISSING', 'DB_UNREACHABLE', 'HTTP_5XX', 'MODEL_UNREACHABLE',
    'SCHEMA_INVALID', 'no_duty_officer', 'missing_signature', 'writeback_failed', 'ILLEGAL_TRANSITION']) {
    assert.ok(codes.has(must), `字典应含 ${must}`);
  }
  for (const e of ERROR_CODES) {
    assert.ok(e.meaning && e.trigger && e.action, `${e.code} 三要素齐全`);
  }
  assert.ok(findCode('ILLEGAL_TRANSITION_open_handed_over'));
});

test('无裸色值 / 无 emoji 当图标（源码静态检查）', () => {
  const files = ['src/export/terminal.ts', 'src/export/xlsx.ts', 'src/export/html.ts', 'src/export/summary.ts'];
  for (const f of files) {
    const src = readFileSync(join(ROOT, f), 'utf8');
    assert.ok(!/#([0-9a-fA-F]{3,6})/.test(src), `${f} 无裸色值`);
  }
  const terminal = readFileSync(join(ROOT, 'src/export/terminal.ts'), 'utf8');
  // 加载态的 ░ 是进度骨架字符，不是 emoji 图标；确认无表情符号
  assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(terminal), '无 emoji');
});
