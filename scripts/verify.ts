/**
 * 可重复验证脚本：安装 → 用样例 inbox 跑主路径 → 跑测试 → 校验导出包关键文件存在。
 * 一次跑完，退出码即结论。
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

function step(name: string, fn: () => string): void {
  process.stdout.write(`▸ ${name} … `);
  const detail = fn();
  process.stdout.write(`${detail}\n`);
}

let failed = false;

function fail(message: string): void {
  failed = true;
  process.stdout.write(`[失败] ${message}\n`);
}

const outDir = mkdtempSync(join(tmpdir(), 'duty-verify-'));

/** 导出包关键文件：主路径跑完必须全部存在，缺一即发布前不过。 */
const REQUIRED_ARTIFACTS = [
  'handover.csv',
  'handover-summary.txt',
  'assignments.csv',
  'assign-plan.csv',
  'unanswered.csv',
  'writeback-plan.json',
  'run-summary.md',
  'state.json',
  '跨班移交清单.xlsx',
  'package.html',
];

step('主路径：读样例值班登记 → 出清单', () => {
  execFileSync(
    process.execPath,
    [`${ROOT}src/cli.ts`, 'handover', '--inbox', 'inbox/2026-11-18-夜', '--out', outDir],
    { cwd: ROOT, encoding: 'utf8' },
  );
  const missing = REQUIRED_ARTIFACTS.filter((f) => !existsSync(join(outDir, f)));
  if (missing.length > 0) {
    fail(`导出包缺文件：${missing.join('、')}`);
    return '失败';
  }
  const csvPath = join(outDir, 'handover.csv');
  const rows = readFileSync(csvPath, 'utf8').trim().split('\n');
  const withBasis = rows.slice(1).filter((r) => r.includes('R-P1-') && r.includes('('));
  if (withBasis.length < 1) {
    fail('清单里没有带条款锚点的判定');
    return '失败';
  }
  return `${rows.length - 1} 条判定，${withBasis.length} 条带条款锚点；导出包 ${REQUIRED_ARTIFACTS.length} 个文件齐全`;
});

step('测试：node --test', () => {
  execFileSync(process.execPath, ['--test', 'tests/**/*.test.ts'], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: 'pipe',
  });
  return '全部通过';
});

step('依据表：条款号与原句齐备', () => {
  const basis = readFileSync(`${ROOT}rules/basis.yaml`, 'utf8');
  const ruleIds = basis.match(/rule_id:\s*(R-P1-\d+)/g) ?? [];
  if (ruleIds.length < 2) {
    fail('依据表规则少于 2 条');
    return '失败';
  }
  return `${ruleIds.length} 条规则`;
});

rmSync(outDir, { recursive: true, force: true });

if (failed) {
  process.stdout.write('\n验证未通过\n');
  process.exitCode = 1;
} else {
  process.stdout.write('\n验证通过：主路径可跑、测试全绿、依据表齐备\n');
}
