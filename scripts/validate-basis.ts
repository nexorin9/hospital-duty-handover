#!/usr/bin/env node
/**
 * 制度依据表逐条校验（npm run basis:validate）
 *
 * 三道闸门，任一不过即非零退出：
 * 1. basis.yaml 恰好含 R-P1-01…R-P1-10 十条，不多不少（表外条款号 = 虚构条款）；
 * 2. 每条 quote 必须能在 rules/basis.snapshot.txt 里逐字命中（制度原文快照，离线可核）；
 * 3. rules/pending.json 每条都标「经验推断」，且不得出现条款号与时限数字（禁止虚构条款外溢）。
 *
 * 这是「判得对」的依据关口：依据表是条款文本的唯一真源，代码里不得另有条款号或原句。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { loadBasis } from '../src/rules/loader.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const BASIS = join(ROOT, 'rules', 'basis.yaml');
const SNAPSHOT = join(ROOT, 'rules', 'basis.snapshot.txt');
const PENDING = join(ROOT, 'rules', 'pending.json');

const EXPECTED_IDS = Array.from({ length: 10 }, (_, i) => `R-P1-${String(i + 1).padStart(2, '0')}`);

/** 折叠空白后比对：制度原文的排版空格/换行不应造成假阴性。 */
function squash(text: string): string {
  return text.replace(/\s+/g, '').replace(/[“”"'‘’]/g, '');
}

const errors: string[] = [];
const table = loadBasis(BASIS);
const snapshot = squash(readFileSync(SNAPSHOT, 'utf8'));

// 闸门 1：rule_id 集合精确匹配
const actualIds = table.rules.map((r) => r.rule_id);
for (const id of EXPECTED_IDS) {
  if (!actualIds.includes(id)) errors.push(`依据表缺少条款 ${id}`);
}
for (const id of actualIds) {
  if (!EXPECTED_IDS.includes(id)) errors.push(`依据表出现表外（虚构）条款 ${id}`);
  if (actualIds.filter((x) => x === id).length > 1) errors.push(`条款 ${id} 重复定义`);
}

// 闸门 2：quote 逐字命中快照
let hit = 0;
for (const rule of table.rules) {
  const q = squash(rule.quote);
  if (q.length === 0) {
    errors.push(`${rule.rule_id} quote 为空`);
  } else if (!snapshot.includes(q)) {
    errors.push(`${rule.rule_id} 原句未在快照命中：「${rule.quote}」`);
  } else {
    hit += 1;
  }
  if (!rule.source_file || !rule.doc_no || !rule.clause) {
    errors.push(`${rule.rule_id} 缺 source_file / doc_no / clause`);
  }
  if (!rule.doc_no.includes('〔2018〕8号')) {
    errors.push(`${rule.rule_id} 文号与语料不符：${rule.doc_no}`);
  }
}

// 闸门 3：pending 全部标经验推断，且无条款号、无 SLA 数字
const pending = JSON.parse(readFileSync(PENDING, 'utf8')) as {
  items: Record<string, unknown>[];
};
for (const [i, item] of pending.items.entries()) {
  if (item.kind !== '经验推断') {
    errors.push(`pending.json 第 ${i + 1} 条未标「经验推断」：${String(item.topic)}`);
  }
  const blob = JSON.stringify(item);
  if (/R-P1-\d{2}/.test(blob)) {
    errors.push(`pending.json 第 ${i + 1} 条出现条款号：${String(item.topic)}`);
  }
  if (/(首响|时限|到位|完成).{0,8}\d+\s*(分钟|小时|min|h)/.test(blob)) {
    errors.push(`pending.json 第 ${i + 1} 条出现时限数字：${String(item.topic)}`);
  }
}

const total = table.rules.length;
console.log(`依据表校验：${hit}/${total} 命中，${total - hit} 条未命中；虚构条款 ${actualIds.filter((id) => !EXPECTED_IDS.includes(id)).length} 条`);
console.log(`条款清单：${actualIds.join(' / ')}`);

if (errors.length > 0) {
  for (const e of errors) console.error(`  [错误] ${e}`);
  process.exitCode = 1;
} else {
  console.log('通过：10/10 命中、0 条虚构条款；pending 条目均为经验推断且无条款号。');
}
