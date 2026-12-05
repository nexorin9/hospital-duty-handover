/**
 * 金标准夹具统计与校验：tests/gold/ 的人工标注样例必须 60 条、负样本 30 条（占比 50%）。
 *
 * 这是「判得对」之前的夹具关口：数量、字段、负样本构成、依据条款、目录隔离任何一项越界，
 * 脚本即非零退出 —— 不让一个「看起来有 60 条」的目录混进后面的混淆矩阵。
 */

import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const GOLD_DIR = join(ROOT, 'tests', 'gold');
const STRESS_DIR = join(ROOT, 'tests', 'stress');
const GENERATOR = join(ROOT, 'scripts', 'gen-corpus.ts');
const BASIS_FILE = join(ROOT, 'rules', 'basis.yaml');

/** 每条样例必须有的字段（判定内核要按这些字段对拍）。 */
export const REQUIRED_FIELDS = [
  'case_id',
  'raw_text',
  'expected_category',
  'expected_urgency',
  'expected_dept_hint',
  'expected_basis_refs',
  'is_negative',
  'annotator_id',
  'disagreement_flag',
  'source_note',
] as const;

/** 扩展字段（本轮补记，供时限 / 跨班移交阶段复用，不参与本任务判定）。 */
export const EXTENSION_FIELDS = [
  'shift_code',
  'raised_at',
  'registered_at',
  'requester_dept',
  'negative_kind',
  'expected_needs_human',
  'label_note',
] as const;

/** 数量门槛：任一越界即非零退出。 */
export const EXPECTED = {
  total: 60,
  positive: 30,
  negative: 30,
  ratio: 0.5,
  kinds: { undecidable: 12, reject: 10, boundary: 8 } as Record<string, number>,
};

export const NEGATIVE_KINDS = ['undecidable', 'reject', 'boundary'] as const;

export interface GoldCase {
  case_id: string;
  shift_code: string | null;
  raised_at: string | null;
  registered_at: string | null;
  requester_dept: string | null;
  raw_text: string;
  expected_category: string | null;
  expected_urgency: string | null;
  expected_dept_hint: string | null;
  expected_basis_refs: { rule_id: string; clause: string; quote: string }[];
  is_negative: boolean;
  negative_kind: string | null;
  expected_needs_human: boolean;
  annotator_id: string;
  disagreement_flag: boolean;
  label_note: string | null;
  source_note: string;
}

export interface GoldStats {
  total: number;
  positive: number;
  negative: number;
  ratio: number;
  kinds: Record<string, number>;
  shifts: Record<string, number>;
  categories: Record<string, number>;
  urgencies: Record<string, number>;
  annotators: Record<string, number>;
  disagreements: number;
}

function bump(map: Record<string, number>, key: string): void {
  map[key] = (map[key] ?? 0) + 1;
}

/** 读夹具并做逐条校验；problems 为硬错误，warnings 为不阻断的提醒。 */
export function loadGold(goldDir: string = GOLD_DIR): {
  cases: GoldCase[];
  problems: string[];
  warnings: string[];
} {
  const problems: string[] = [];
  const warnings: string[] = [];
  const cases: GoldCase[] = [];

  const indexPath = join(goldDir, 'index.json');
  if (!existsSync(indexPath)) {
    return { cases, problems: [`缺少 ${indexPath}`], warnings };
  }
  let index: { cases?: { case_id: string; file: string }[] };
  try {
    index = JSON.parse(readFileSync(indexPath, 'utf8'));
  } catch (err) {
    return { cases, problems: [`index.json 不是合法 JSON：${(err as Error).message}`], warnings };
  }
  if (!Array.isArray(index.cases) || index.cases.length === 0) {
    return { cases, problems: ['index.json 里的 cases 列表为空或缺失'], warnings };
  }

  const seen = new Set<string>();
  for (const entry of index.cases) {
    const filePath = join(goldDir, entry.file ?? '');
    if (!existsSync(filePath)) {
      problems.push(`index.json 列出的 ${entry.file} 不存在`);
      continue;
    }
    let c: GoldCase;
    try {
      c = JSON.parse(readFileSync(filePath, 'utf8')) as GoldCase;
    } catch (err) {
      problems.push(`${entry.file} 不是合法 JSON：${(err as Error).message}`);
      continue;
    }
    for (const field of REQUIRED_FIELDS) {
      if (!(field in c) || c[field] === undefined) {
        problems.push(`${entry.file} 缺少必填字段 ${field}`);
      }
    }
    for (const field of EXTENSION_FIELDS) {
      if (!(field in c)) {
        warnings.push(`${entry.file} 缺扩展字段 ${field}`);
      }
    }
    if (c.case_id !== entry.case_id) {
      problems.push(`${entry.file} 的 case_id（${c.case_id}）与 index.json（${entry.case_id}）不一致`);
    }
    if (seen.has(c.case_id)) {
      problems.push(`case_id 重复：${c.case_id}`);
    }
    seen.add(c.case_id);
    if (typeof c.is_negative !== 'boolean') {
      problems.push(`${c.case_id} 的 is_negative 不是布尔值`);
    }
    if (typeof c.expected_needs_human !== 'boolean') {
      problems.push(`${c.case_id} 的 expected_needs_human 不是布尔值`);
    }
    if (typeof c.disagreement_flag !== 'boolean') {
      problems.push(`${c.case_id} 的 disagreement_flag 不是布尔值`);
    }
    if (c.is_negative) {
      if (!c.negative_kind || !NEGATIVE_KINDS.includes(c.negative_kind as never)) {
        problems.push(`${c.case_id} 是负样本但 negative_kind 非法（${c.negative_kind}）`);
      }
    } else if (c.negative_kind !== null) {
      problems.push(`${c.case_id} 是正样本却带了 negative_kind（${c.negative_kind}）`);
    }
    if (c.negative_kind === 'reject') {
      if (
        c.expected_category !== null ||
        c.expected_urgency !== null ||
        c.expected_dept_hint !== null
      ) {
        problems.push(`${c.case_id} 是「应拒绝」样例，不应给出分类结论（expected_* 须为 null）`);
      }
    }
    if (!Array.isArray(c.expected_basis_refs)) {
      problems.push(`${c.case_id} 的 expected_basis_refs 不是数组`);
    } else {
      for (const ref of c.expected_basis_refs) {
        if (!ref?.rule_id || !ref?.clause || !ref?.quote) {
          problems.push(`${c.case_id} 有依据引用缺 rule_id / clause / quote`);
          continue;
        }
        if (!/^R-P1-\d{2}$/.test(ref.rule_id)) {
          problems.push(`${c.case_id} 的依据 ${ref.rule_id} 不在本轮规则编号体系内`);
        }
      }
    }
    if (!c.annotator_id) {
      problems.push(`${c.case_id} 缺 annotator_id`);
    }
    if (!c.source_note) {
      problems.push(`${c.case_id} 缺 source_note`);
    }
    cases.push(c);
  }

  // 目录与文件数一致性：夹具目录里不能藏没进 index.json 的样例
  const listed = new Set(index.cases.map((c) => c.file));
  for (const f of readdirSync(goldDir)) {
    if (f === 'index.json' || f === 'README.md') continue;
    if (!listed.has(f)) {
      problems.push(`tests/gold/${f} 未登记进 index.json`);
    }
  }

  return { cases, problems, warnings };
}

/** 依据表交叉核对：夹具里引用的条款原句必须与 rules/basis.yaml 一致（依据表未收录的先记提醒）。 */
export function crossCheckBasis(cases: GoldCase[]): { problems: string[]; warnings: string[] } {
  const problems: string[] = [];
  const warnings: string[] = [];
  if (!existsSync(BASIS_FILE)) {
    return { problems, warnings: ['rules/basis.yaml 尚未落盘，跳过条款原句交叉核对'] };
  }
  const basisRaw = readFileSync(BASIS_FILE, 'utf8');
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
  for (const c of cases) {
    for (const ref of c.expected_basis_refs) {
      const re = new RegExp(`rule_id:\\s*${ref.rule_id}[\\s\\S]*?quote:\\s*>?-\\s*\\n?\\s*([^\\n]+)`);
      const m = basisRaw.match(re);
      if (!m) {
        warnings.push(`${c.case_id} 引用的 ${ref.rule_id} 尚未收录进 rules/basis.yaml（任务 4 补齐后复核）`);
        continue;
      }
      const basisQuote = norm((m[1] ?? '').replace(/\s*#.*$/, ''));
      if (basisQuote !== norm(ref.quote)) {
        problems.push(`${c.case_id} 的 ${ref.rule_id} 条款原句与 rules/basis.yaml 不一致`);
      }
    }
  }
  return { problems, warnings };
}

/** 隔离纪律：生成器造的数据只进 tests/stress/，与 tests/gold/ 物理分离。 */
/**
 * 生成器不得「写入」金标准目录。判定方式：找出源码里真正的文件写入调用，
 * 看其目标路径是否指向 gold；只在注释 / 字符串里提到 tests/gold（例如声明不写、日志说明）
 * 不算违规 —— 否则守约的声明反而会被误判。
 */
function generatorWritesToGold(source: string): boolean {
  // 去掉块注释与行注释，避免注释里的「绝不写 tests/gold」被当成写入
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
  // 匹配 import 进来的写函数：writeFileSync / appendFileSync / mkdirSync / createWriteStream / rmSync / copyFileSync / renameSync
  const writeCall = /\b(writeFileSync|writeFile|appendFileSync|appendFile|mkdirSync|createWriteStream|rmSync|rmdirSync|unlinkSync|copyFileSync|renameSync)\s*\(([^)]*)\)/g;
  let m: RegExpExecArray | null;
  while ((m = writeCall.exec(code)) !== null) {
    const args = m[2] ?? '';
    // 目标是 GOLD_DIR 变量或以字符串形式出现的 gold 路径
    if (/GOLD_DIR|['"][^'"]*tests[\\/]gold/.test(args)) return true;
  }
  return false;
}

export function checkIsolation(goldDir: string = GOLD_DIR): { problems: string[]; warnings: string[] } {
  const problems: string[] = [];
  const warnings: string[] = [];
  if (goldDir.startsWith(STRESS_DIR) || STRESS_DIR.startsWith(goldDir)) {
    problems.push('tests/gold 与 tests/stress 目录重叠，样例未被物理分离');
  }
  if (existsSync(GENERATOR)) {
    const gen = readFileSync(GENERATOR, 'utf8');
    if (generatorWritesToGold(gen)) {
      problems.push('scripts/gen-corpus.ts 存在写入 tests/gold 的调用，生成器不得写入金标准目录');
    }
  } else {
    warnings.push('scripts/gen-corpus.ts 尚未落盘（任务 37），生成器写入路径未复核');
  }
  return { problems, warnings };
}

export function computeStats(cases: GoldCase[]): GoldStats {
  const stats: GoldStats = {
    total: cases.length,
    positive: 0,
    negative: 0,
    ratio: 0,
    kinds: {},
    shifts: {},
    categories: {},
    urgencies: {},
    annotators: {},
    disagreements: 0,
  };
  for (const c of cases) {
    if (c.is_negative) {
      stats.negative += 1;
      bump(stats.kinds, c.negative_kind ?? 'unknown');
    } else {
      stats.positive += 1;
    }
    // 类别 / 紧急度分布：只有「应拒绝」样例没有分类结论，其余按人工标注计入
    bump(stats.categories, c.expected_category ?? '(拒收，不判类别)');
    bump(stats.urgencies, c.expected_urgency ?? '(拒收，不判紧急度)');
    bump(stats.shifts, c.shift_code ?? '(空)');
    bump(stats.annotators, c.annotator_id ?? '(空)');
    if (c.disagreement_flag) stats.disagreements += 1;
  }
  stats.ratio = stats.total ? stats.negative / stats.total : 0;
  return stats;
}

/** 数量门槛校验：越界即不通过。 */
export function checkBounds(stats: GoldStats): string[] {
  const problems: string[] = [];
  if (stats.total !== EXPECTED.total) {
    problems.push(`总条数 ${stats.total} ≠ ${EXPECTED.total}`);
  }
  if (stats.negative !== EXPECTED.negative) {
    problems.push(`负样本 ${stats.negative} ≠ ${EXPECTED.negative}`);
  }
  if (stats.positive !== EXPECTED.positive) {
    problems.push(`正样本 ${stats.positive} ≠ ${EXPECTED.positive}`);
  }
  if (Math.abs(stats.ratio - EXPECTED.ratio) > 1e-9) {
    problems.push(`负样本占比 ${(stats.ratio * 100).toFixed(1)}% ≠ 50%`);
  }
  for (const kind of NEGATIVE_KINDS) {
    const got = stats.kinds[kind] ?? 0;
    if (got !== EXPECTED.kinds[kind]) {
      problems.push(`负样本「${kind}」${got} 条 ≠ ${EXPECTED.kinds[kind]} 条`);
    }
  }
  const unknown = Object.keys(stats.kinds).filter((k) => !NEGATIVE_KINDS.includes(k as never));
  if (unknown.length > 0) {
    problems.push(`负样本出现未知分类：${unknown.join('、')}`);
  }
  return problems;
}

function fmt(map: Record<string, number>): string {
  return Object.entries(map)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([k, v]) => `${k} ${v}`)
    .join(' / ');
}

export function main(): number {
  const { cases, problems, warnings } = loadGold();
  const stats = computeStats(cases);
  const basis = crossCheckBasis(cases);
  const isolation = checkIsolation();
  const allProblems = [...problems, ...basis.problems, ...isolation.problems];
  const allWarnings = [...warnings, ...basis.warnings, ...isolation.warnings];

  process.stdout.write('金标准夹具统计（tests/gold/）\n');
  process.stdout.write(`  总条数        ${stats.total}\n`);
  process.stdout.write(`  正样本        ${stats.positive}\n`);
  process.stdout.write(`  负样本        ${stats.negative}\n`);
  process.stdout.write(`  负样本占比    ${(stats.ratio * 100).toFixed(0)}%\n`);
  process.stdout.write(
    `  负样本分类    应判不出 ${stats.kinds.undecidable ?? 0} / 应拒绝 ${stats.kinds.reject ?? 0} / 应判错边界 ${stats.kinds.boundary ?? 0}\n`,
  );
  process.stdout.write(`  班次分布      ${fmt(stats.shifts)}\n`);
  process.stdout.write(`  类别分布      ${fmt(stats.categories)}\n`);
  process.stdout.write(`  紧急度分布    ${fmt(stats.urgencies)}\n`);
  process.stdout.write(`  标注人        ${fmt(stats.annotators)}\n`);
  process.stdout.write(`  有分歧标记    ${stats.disagreements}\n`);

  const bounds = checkBounds(stats);
  if (bounds.length > 0) {
    for (const p of bounds) process.stdout.write(`[越界] ${p}\n`);
  }
  for (const w of allWarnings) process.stdout.write(`[提醒] ${w}\n`);
  for (const p of allProblems) process.stdout.write(`[错误] ${p}\n`);

  if (bounds.length > 0 || allProblems.length > 0) {
    process.stdout.write('金标准夹具未达门槛\n');
    return 1;
  }
  process.stdout.write('金标准夹具校验通过：60 条 / 负样本 30 条（50%），字段与隔离纪律齐备\n');
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(main());
}
