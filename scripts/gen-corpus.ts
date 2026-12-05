#!/usr/bin/env node
/**
 * 值班登记语料合成生成器（task 37）
 *
 * - 按班次模板合成：科室 12 类 × 事项 6 类 × 紧急度 3 类 + 口吻变体；
 * - --seed 固定随机种子 + --count 规模参数：同参数两次运行逐字节一致；
 * - 断网降级：生成只依赖随仓库发布的字典，无任何外部请求；
 * - 脏数据比例可配：缺列 / 时间倒挂 / 空关键字段 / 超长原文 / GB18030 生僻字；
 * - 产出 tests/stress/ 压力集（默认 1000）与 tests/fixtures/ 三路样例 37 条（含 5 条脏行）；
 * - 绝不写 tests/gold/（人工标注夹具，物理隔离）。
 */
import { mkdirSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import iconv from 'iconv-lite';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const STRESS_DIR = join(ROOT, 'tests', 'stress');
const FIXTURE_DIR = join(ROOT, 'tests', 'fixtures');
const GOLD_DIR = join(ROOT, 'tests', 'gold');

export const DEPTS = [
  '心内科', '普外科', '骨科', '呼吸内科', '消化内科', '神经内科',
  '妇产科', '儿科', '急诊科', '麻醉科', '重症医学科', '放射科',
] as const;
export const ITEMS = [
  { title: '夜间会诊', text: '请{dept}医师到床旁会诊评估' },
  { title: '急危重抢救', text: '{dept}患者病情危重，需立即抢救' },
  { title: '转运', text: '{dept}患者需转运至手术室' },
  { title: '物资领用', text: '{dept}申请领取氧气与耗材' },
  { title: '非诊疗事务', text: '{dept}病区空调故障需报修' },
  { title: '四级手术交班', text: '{dept}四级手术当日患者需床旁交班' },
] as const;
export const URGENCIES = ['急', '急危重', '普通'] as const;
export const SOURCES = ['电话', '科室群', '纸质', 'OA'] as const;
/** 口吻变体：否定结构 / 错别字 / 简称 / 语序颠倒。 */
export const STYLE_VARIANTS = [
  (s: string) => s,
  (s: string) => s.replace('医师', '医生'),
  (s: string) => s.replace(/医师到床旁/g, '到床旁医师'),
  (s: string) => s.replace('病情危重', '病晴危重'),
  (s: string) => s.replace(/到床旁会诊评估/, '会诊，主任在台下手术，请另派'),
  (s: string) => s.replace('需立即抢救', '需要马上抢救，生命体征不稳'),
] as const;

export type DirtyKind = 'missing_col' | 'time_reversed' | 'empty_key' | 'overlong' | 'gb18030';

/** mulberry32：确定性伪随机，同 seed 必得同序列。 */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface CorpusOptions {
  seed: number;
  count: number;
  /** 脏行混入比例（0–1） */
  dirtyRate: number;
  /** 夜班窗口基线日期 */
  date: string;
}

export interface GeneratedRow {
  fields: string[];
  dirty?: DirtyKind;
  gb18030?: boolean;
  expectIssue?: string;
}

const HEADER = ['登记时间', '来源', '科室', '事项', '原文'] as const;

function pick<T>(rng: () => number, arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length)] as T;
}

/** 夜班窗口 20:00→次日 08:00：20–23 点用当日日期，00–07 点用次日日期。 */
function nextDay(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, (m ?? 1) - 1, (d ?? 1) + 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function clockFor(rng: () => number, baseDate: string): { clock: string; date: string } {
  const h = 20 + Math.floor(rng() * 12);
  const hour = h % 24;
  const minute = Math.floor(rng() * 60);
  return {
    clock: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    date: hour < 8 ? nextDay(baseDate) : baseDate,
  };
}

/** 生成一行登记；dirty 指定则按该类型造脏。 */
export function makeRow(rng: () => number, date: string, dirty?: DirtyKind): GeneratedRow {
  const dept = pick(rng, DEPTS);
  const item = pick(rng, ITEMS);
  const urgency = pick(rng, URGENCIES);
  const source = pick(rng, SOURCES);
  const style = pick(rng, STYLE_VARIANTS);
  const body = item.text.replace('{dept}', dept);
  const raw = style(`${urgency}，${body}`);
  const clk = clockFor(rng, date);
  const time = `${clk.date} ${clk.clock}`;
  const clean = [time, source, dept, item.title, raw];

  switch (dirty) {
    case 'missing_col':
      return { fields: clean.slice(0, 4), dirty, expectIssue: 'ROW_FIELD_MISSING' };
    case 'time_reversed':
      // 登记 20:00，原文事件 22:30（晚于登记）→ 时间倒挂
      return {
        fields: [`${date} 20:00`, source, dept, item.title, `${raw}（22:30 发生）`],
        dirty, expectIssue: 'TIME_REVERSED',
      };
    case 'empty_key':
      return { fields: [time, source, '', item.title, raw], dirty, expectIssue: 'needs_human' };
    case 'overlong':
      return { fields: [time, source, dept, item.title, raw.repeat(40)], dirty, expectIssue: 'OVERLONG_TEXT' };
    case 'gb18030':
      return { fields: [time, source, dept, item.title, `${raw}（患者名含生僻字㑇）`], dirty, gb18030: true };
    default:
      return { fields: clean };
  }
}

const DIRTY_KINDS: DirtyKind[] = ['missing_col', 'time_reversed', 'empty_key', 'overlong', 'gb18030'];

/** 生成 CSV 文本（混编码：gb18030 行单独用 iconv 编码后拼接）。 */
export function buildCsv(rows: GeneratedRow[]): Buffer {
  const esc = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const chunks: Buffer[] = [Buffer.from(`${HEADER.join(',')}\n`, 'utf8')];
  for (const row of rows) {
    const line = `${row.fields.map(esc).join(',')}\n`;
    chunks.push(row.gb18030 ? iconv.encode(line, 'gb18030') : Buffer.from(line, 'utf8'));
  }
  return Buffer.concat(chunks);
}

function guardGoldDir(): void {
  if (existsSync(GOLD_DIR)) {
    // 生成器的源码不得写进 gold；运行时也不得往 gold 落任何文件。
    const stray = readdirSync(GOLD_DIR).filter((f) => f.startsWith('STRESS') || f.includes('generated'));
    if (stray.length > 0) throw new Error(`生成器污染了 tests/gold/：${stray.join('、')}`);
  }
}

export function generate(options: CorpusOptions): { stress: Buffer; fixtures: Buffer; manifest: string } {
  guardGoldDir();
  const rng = seededRandom(options.seed);
  const rows: GeneratedRow[] = [];
  const dirtyCount = Math.round(options.count * options.dirtyRate);
  const dirtyAt = new Set<number>();
  for (let i = 0; i < dirtyCount; i += 1) {
    dirtyAt.add(Math.floor(rng() * options.count));
  }
  for (let i = 0; i < options.count; i += 1) {
    rows.push(makeRow(rng, options.date, dirtyAt.has(i) ? DIRTY_KINDS[i % DIRTY_KINDS.length] : undefined));
  }

  // 三路样例固定 37 条，含 5 条脏行（每种脏类型一条）
  const fixtureRows: GeneratedRow[] = [];
  for (let i = 0; i < 37; i += 1) {
    const isDirty = i < 5;
    fixtureRows.push(makeRow(rng, options.date, isDirty ? DIRTY_KINDS[i] : undefined));
  }
  const manifest = JSON.stringify(
    {
      seed: options.seed,
      count: options.count,
      dirtyRate: options.dirtyRate,
      date: options.date,
      stress_rows: rows.length,
      fixture_rows: fixtureRows.length,
      fixture_dirty: fixtureRows.filter((r) => r.dirty).length,
      note: '生成器只产 tests/stress 与 tests/fixtures，人工标注金标准 tests/gold 物理隔离',
    },
    null,
    2,
  );
  return {
    stress: buildCsv(rows),
    fixtures: buildCsv(fixtureRows),
    manifest: `${manifest}\n`,
  };
}

function parseArgs(argv: string[]): CorpusOptions {
  const get = (flag: string, fallback: string) => {
    const at = argv.indexOf(flag);
    return at >= 0 && argv[at + 1] ? argv[at + 1]! : fallback;
  };
  return {
    seed: Number(get('--seed', '20261118')),
    count: Number(get('--count', '1000')),
    dirtyRate: Number(get('--dirty-rate', '0.05')),
    date: get('--date', '2026-11-18'),
  };
}

export function main(argv: string[]): number {
  const options = parseArgs(argv);
  if (!Number.isFinite(options.seed) || !Number.isFinite(options.count) || options.count <= 0) {
    console.error('--seed / --count 必须是正整数');
    return 2;
  }
  const out = generate(options);
  mkdirSync(STRESS_DIR, { recursive: true });
  mkdirSync(FIXTURE_DIR, { recursive: true });
  writeFileSync(join(STRESS_DIR, 'requests-1000.csv'), out.stress);
  writeFileSync(join(STRESS_DIR, 'manifest.json'), out.manifest, 'utf8');
  writeFileSync(join(FIXTURE_DIR, 'requests-37.csv'), out.fixtures);
  writeFileSync(join(FIXTURE_DIR, 'manifest.json'), out.manifest.replace('"stress_rows"', '"fixture_source_rows"'), 'utf8');
  console.log(
    `语料生成完成：seed=${options.seed} count=${options.count} ` +
      `压力集 ${Math.round(out.stress.length / 1024)}KB，三路样例 37 条（含 5 条脏行）；未写 tests/gold/`,
  );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
