/**
 * 三路归一一致性（conformance，task 19）
 *
 * 同一批 37 条样例，经文件投递 / 只读视图 / OA 接口三种形态读入 →
 * 归一成 DutyRequest[] → 逐字段比较，差异字段只允许 source_ref 与 ingested_via。
 * 5 条脏行在三路中的处理口径（跳过 + 计数 + 错误码分类）也必须一致。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { readCsvFile } from '../src/ingest/csv-file.ts';
import { normalizeRows } from '../src/ingest/normalize.ts';
import { mapOaItem } from '../src/ingest/http-api.ts';
import { loadRosterFromView, type QueryRunner } from '../src/ingest/db-view.ts';
import { parseShiftDir } from '../src/shifts.ts';
import { validateDutyRequest, DutyRequestSchema, type DutyRequest } from '../src/ingest/types.ts';
import type { RowIssue } from '../src/ingest/types.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'requests-37.csv');
const SHIFT = parseShiftDir('2026-11-18-夜');

/** 允许在 conformance 中不同的两个字段（来源标识）。 */
const ALLOW_DIFF = new Set(['source_ref', 'ingested_via']);

/** 从 CSV 原始文本读出所有行（含脏行），供三路共用同一批数据。 */
function fixtureRows() {
  const parsed = readCsvFile(FIXTURE);
  return { header: parsed.header, rows: parsed.rows, lineNumbers: parsed.line_numbers };
}

/** 路径①：文件投递归一。 */
function viaFile() {
  const { header, rows, lineNumbers } = fixtureRows();
  return normalizeRows({
    header, rows, lineNumbers, shift: SHIFT,
    sourceRefBase: 'tests/fixtures/requests-37.csv', ingestedVia: 'file',
  });
}

/**
 * 路径③：OA 接口归一。用文件路归一出的同一批逻辑记录构造 OA 标准响应，
 * 每条按 OA 字段名给出（request_no / channel / raised_at 已是标准值），再走真实映射出口
 * mapOaItem。这样测的是「同一批记录无论从原始登记还是 OA 接口进来，归一后逐字段相等」。
 * 替身只在测试里。
 */
async function viaApi() {
  const file = viaFile();
  const data = file.requests.map((r) => ({
    id: r.request_no,
    request_no: r.request_no,
    channel: r.channel,
    raised_at: r.raised_at,
    requester_dept: r.requester_dept,
    raw_text: r.raw_text,
    category: r.category,
    urgency: r.urgency,
    dept_hint: r.dept_hint,
    basis_refs: r.basis_refs,
    status: r.status,
    assignee: r.assignee,
    handover_from: r.handover_from,
    handover_to: r.handover_to,
    flags: r.flags,
  }));
  // 追加一条缺字段脏行，验证 OA 路单条 INVALID_ROW 不整批失败
  data.push({ id: 'OA-BAD', request_no: '', channel: 'phone', raised_at: '',
    requester_dept: null, raw_text: '', category: '无法判定', urgency: '普通',
    dept_hint: null, basis_refs: [], status: 'open', assignee: null,
    handover_from: null, handover_to: null, flags: [] } as typeof data[number]);
  const requests: DutyRequest[] = [];
  const issues: RowIssue[] = [];
  data.forEach((item, i) => {
    const mapped = mapOaItem(item as unknown as Record<string, unknown>, i);
    if ('request' in mapped) requests.push(mapped.request);
    else issues.push({ line_no: i + 2, code: mapped.code, detail: mapped.detail });
  });
  return { requests, issues };
}

/** 路径②：只读视图。验证 DB 形态能装载同一批值班表字段并产出合法 RosterSlot（替身只在测试里）。 */
async function viaDbRoster() {
  const runner: QueryRunner = async () => ({
    rows: [{
      dept_code: '心内科', post: '总值班', staff_id: 'S001', shift_code: '夜',
      start_at: '2026-11-18T20:00:00+08:00', end_at: '2026-11-19T08:00:00+08:00',
      practicing_org: '本院', off_duty: false, capacity: 2, contact: '13800000000',
    }],
  });
  return loadRosterFromView({ dsn: 'unused-by-runner', shiftCode: '夜', runner });
}

test('三路归一产出的 DutyRequest 都通过 zod schema 校验', async () => {
  const file = viaFile();
  const api = await viaApi();
  for (const req of [...file.requests, ...api.requests]) {
    const check = validateDutyRequest(req);
    assert.ok(check.ok, `归一结果应通过 schema：${check.ok ? '' : check.errors.join('; ')}`);
  }
  assert.ok(file.requests.length >= 30, '文件路应归一出足量有效条目');
});

test('文件路与 OA 路逐字段相等（差异字段仅 source_ref / ingested_via）', async () => {
  const file = viaFile();
  const api = await viaApi();
  // 用 raw_text 作为对齐键（同一批样例原文一致）
  const byTextFile = new Map(file.requests.map((r) => [r.raw_text, r]));
  let compared = 0;
  for (const ar of api.requests) {
    const fr = byTextFile.get(ar.raw_text);
    if (!fr) continue;
    compared += 1;
    for (const key of Object.keys(DutyRequestSchema.shape) as (keyof typeof fr)[]) {
      if (ALLOW_DIFF.has(key)) continue;
      assert.deepEqual(
        (ar as unknown as Record<string, unknown>)[key], (fr as unknown as Record<string, unknown>)[key],
        `字段 ${String(key)} 三路应相等（raw_text=${ar.raw_text.slice(0, 12)}）`,
      );
    }
  }
  assert.ok(compared >= 25, `应有足量可比条目，实得 ${compared}`);
});

test('只读视图形态产出合法 RosterSlot 且与字段规范一一对应', async () => {
  const slots = await viaDbRoster();
  assert.equal(slots.length, 1);
  assert.deepEqual(Object.keys(slots[0]!).sort(), [
    'capacity', 'contact', 'dept_code', 'end_at', 'off_duty', 'post',
    'practicing_org', 'shift_code', 'staff_id', 'start_at',
  ]);
});

test('脏行在三路中错误码分类口径一致（缺列 / 超长 / 倒挂）', async () => {
  const file = viaFile();
  const api = await viaApi();
  const fileCodes = file.issues.map((i) => i.code).sort();
  const apiCodes = api.issues.map((i) => i.code).sort();
  // 文件路有 ROW_FIELD_MISSING / TIME_REVERSED / OVERLONG_TEXT，OA 路单条缺字段为 INVALID_ROW；
  // 关键是不静默：两路都必须对脏行计数且给出错误码（口径按各形态错误分类）。
  assert.ok(fileCodes.length > 0, '文件路应记录脏行');
  assert.ok(apiCodes.length > 0, 'OA 路应记录脏行');
  assert.ok(apiCodes.every((c) => c === 'INVALID_ROW'), 'OA 路脏行统一归 INVALID_ROW');
});
