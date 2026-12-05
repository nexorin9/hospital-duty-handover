/**
 * 金标准夹具的回归用例：数量门槛、字段齐备、负样本构成、隔离纪律。
 * 夹具被人手改坏（少一条、负样本被换成正样本、生成器写进了本目录）时，这里必须先红。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  EXPECTED,
  REQUIRED_FIELDS,
  computeStats,
  checkBounds,
  checkIsolation,
  crossCheckBasis,
  loadGold,
} from '../scripts/gold-stats.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const GOLD_DIR = join(ROOT, 'tests', 'gold');

test('金标准夹具：60 条 / 负样本 30 条（50%）', () => {
  const { cases, problems } = loadGold(GOLD_DIR);
  assert.deepEqual(problems, [], `夹具存在硬错误：\n${problems.join('\n')}`);

  const stats = computeStats(cases);
  assert.equal(stats.total, EXPECTED.total);
  assert.equal(stats.negative, EXPECTED.negative);
  assert.equal(stats.positive, EXPECTED.positive);
  assert.equal(stats.ratio, EXPECTED.ratio);
  assert.deepEqual(checkBounds(stats), []);
});

test('金标准夹具：负样本三类构成 12 / 10 / 8', () => {
  const { cases } = loadGold(GOLD_DIR);
  const stats = computeStats(cases);
  assert.equal(stats.kinds.undecidable, EXPECTED.kinds.undecidable);
  assert.equal(stats.kinds.reject, EXPECTED.kinds.reject);
  assert.equal(stats.kinds.boundary, EXPECTED.kinds.boundary);
});

test('金标准夹具：每条都有必填字段、标注人、依据编号合法', () => {
  const { cases, problems } = loadGold(GOLD_DIR);
  assert.deepEqual(problems, []);
  for (const c of cases) {
    for (const field of REQUIRED_FIELDS) {
      assert.ok(field in c, `${c.case_id} 缺字段 ${field}`);
    }
    assert.ok(c.annotator_id.length > 0, `${c.case_id} 缺标注人`);
    assert.ok(c.source_note.length > 0, `${c.case_id} 缺来源说明`);
    for (const ref of c.expected_basis_refs) {
      assert.match(ref.rule_id, /^R-P1-\d{2}$/, `${c.case_id} 依据编号非法：${ref.rule_id}`);
      assert.ok(ref.clause.length > 0 && ref.quote.length > 0, `${c.case_id} 依据缺条款号或原句`);
    }
  }
});

test('金标准夹具：「应拒绝」样例不给出分类结论', () => {
  const { cases } = loadGold(GOLD_DIR);
  for (const c of cases.filter((x) => x.negative_kind === 'reject')) {
    assert.equal(c.expected_category, null, `${c.case_id} 不应有类别结论`);
    assert.equal(c.expected_urgency, null, `${c.case_id} 不应有紧急度结论`);
    assert.equal(c.expected_dept_hint, null, `${c.case_id} 不应有科室结论`);
    assert.equal(c.expected_needs_human, true, `${c.case_id} 期望转人工`);
  }
});

test('金标准夹具：依据原句与 rules/basis.yaml 逐字一致（已收录的条款）', () => {
  const { cases } = loadGold(GOLD_DIR);
  const { problems } = crossCheckBasis(cases);
  assert.deepEqual(problems, [], problems.join('\n'));
});

test('金标准夹具：与生成器输出物理隔离', () => {
  const { problems } = checkIsolation(GOLD_DIR);
  assert.deepEqual(problems, []);
  // 夹具里不得出现生成器标记（生成器造的数据只进 tests/stress/）
  const index = JSON.parse(readFileSync(join(GOLD_DIR, 'index.json'), 'utf8')) as {
    cases: { file: string }[];
  };
  for (const entry of index.cases) {
    const raw = readFileSync(join(GOLD_DIR, entry.file), 'utf8');
    assert.ok(!raw.includes('generated_by'), `${entry.file} 带生成器标记`);
    assert.ok(!raw.includes('"seed"'), `${entry.file} 带生成器种子标记`);
  }
});

test('金标准夹具：index.json 与样例文件一一对应', () => {
  const { cases } = loadGold(GOLD_DIR);
  assert.equal(cases.length, 60);
  const ids = new Set(cases.map((c) => c.case_id));
  assert.equal(ids.size, 60);
  assert.ok(existsSync(join(GOLD_DIR, 'README.md')), '夹具说明缺失');
});
