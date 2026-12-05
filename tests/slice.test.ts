/**
 * 端到端竖切：一条命令 → 落盘产物 → 终端摘要。
 * 「做完之后凭什么说它成了」——这里验的就是那条命令。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const INBOX = 'inbox/2026-11-18-夜';

function runSlice(outDir: string): string {
  return execFileSync(
    process.execPath,
    [`${ROOT}src/cli.ts`, 'handover', '--inbox', INBOX, '--out', outDir],
    { cwd: ROOT, encoding: 'utf8' },
  );
}

test('一条命令跑完一个班次：产出带条款锚点的清单与终端摘要', () => {
  const outDir = mkdtempSync(join(tmpdir(), 'duty-handover-'));
  const stdout = runSlice(outDir);

  const csvPath = join(outDir, 'handover.csv');
  assert.ok(existsSync(csvPath), '应当产出 out/<班次>/handover.csv');
  const csv = readFileSync(csvPath, 'utf8');

  // 至少一条判定带条款号与依据原句
  const rows = csv.trim().split('\n');
  assert.ok(rows.length >= 2, '清单至少有表头 + 1 条判定');
  const withBasis = rows.slice(1).filter((r) => r.includes('R-P1-09') && r.includes('三(2)-2'));
  assert.ok(withBasis.length >= 1, '至少一条判定带 R-P1-09 条款锚点');
  assert.match(csv, /急会诊应当在会诊请求发出后10分钟内到位/);

  // 终端摘要：含脏行计数与产物路径
  assert.match(stdout, /读入 15 条/);
  assert.match(stdout, /跳过 2/);
  assert.match(stdout, /ROW_FIELD_MISSING/);
  assert.match(stdout, /TIME_REVERSED/);
  assert.match(stdout, /handover\.csv/);

  // 摘要同时留痕到文件，便于交班记录归档
  assert.ok(existsSync(join(outDir, 'handover-summary.txt')));
});

test('同一输入重跑两次：清单逐字节一致（可复算）', () => {
  const a = mkdtempSync(join(tmpdir(), 'duty-handover-a-'));
  const b = mkdtempSync(join(tmpdir(), 'duty-handover-b-'));
  runSlice(a);
  runSlice(b);
  const csvA = readFileSync(join(a, 'handover.csv'), 'utf8');
  const csvB = readFileSync(join(b, 'handover.csv'), 'utf8');
  assert.equal(csvA, csvB);
});

test('清单每行都带幂等键与来源引用', () => {
  const outDir = mkdtempSync(join(tmpdir(), 'duty-handover-'));
  runSlice(outDir);
  const rows = readFileSync(join(outDir, 'handover.csv'), 'utf8').trim().split('\n');
  const header = rows[0] ?? '';
  for (const col of ['请求号', '登记时间', '依据条款', '依据原句', '状态', '幂等键', '来源引用']) {
    assert.ok(header.includes(col), `清单表头应当含「${col}」`);
  }
  const first = rows[1] ?? '';
  assert.match(first, /DR-20261118-夜-\d{3}/);
  assert.match(first, /[0-9a-f]{64}/);
  assert.match(first, /requests\.csv#L\d+/);
});
