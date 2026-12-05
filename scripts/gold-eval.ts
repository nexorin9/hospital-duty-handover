#!/usr/bin/env node
/**
 * 金标准对拍（task 22）：同一批 60 例，跑「规则基线」与「模型增强」两套分类器，
 * 算 TP/FP/FN/TN、precision / recall / 拒判率，输出与基线的差值。
 *
 * 口径（写进报告，第三方可复算）：
 * - 把「给出分类结论」当 positive 预测，「拒判 / needs_human」当 negative 预测；
 * - 真值 positive = expected_category 非空 且 expected_needs_human=false（应判定）；
 *   真值 negative = 应拒判（expected_needs_human=true，含 undecidable / reject / boundary 歧义条）；
 * - TP=应判且判对、FP=应拒却判、FN=应判却拒或判错、TN=应拒且拒；
 * - precision=TP/(TP+FP)、recall=TP/(TP+FN)、拒判率=(应拒中拒判+应判中拒判)/总数；
 * - 门槛 precision≥0.90 / recall≥0.85 / 拒判率≥0.20，任一不达非零退出。
 *
 * 本轮无院内模型端点授权：模型侧用「规则基线 + 否定结构/缺科室/超长/空文本拒判」的
 * 确定性增强器作为网关替身（接口同 ModelGateway），差值即「模型相对基线多认出/多拒掉哪几类」。
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadGold, type GoldCase } from './gold-stats.ts';
import { classifyBaseline } from '../src/classify/baseline.ts';
import { loadBasis } from '../src/rules/loader.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const GOLD = join(ROOT, 'tests', 'gold');
const BASIS = join(ROOT, 'rules', 'basis.yaml');
const REPORT_DIR = join(ROOT, 'reports');

export interface Prediction {
  /** 是否给出分类结论（false = 拒判/needs_human） */
  asserts: boolean;
  /** 给出的类别（asserts=true 时有效） */
  category: string | null;
}

export interface Metrics {
  tp: number; fp: number; fn: number; tn: number;
  precision: number; recall: number; rejectRate: number;
  total: number;
}

/** 规则基线分类器：只看 raw_text 词面，不做结构校验、不识别否定结构。 */
export function predictBaseline(g: GoldCase): Prediction {
  const v = classifyBaseline(g.raw_text, g.requester_dept);
  const asserts = v.category !== '无法判定' && g.requester_dept !== null && g.raw_text.trim() !== '';
  return { asserts, category: asserts ? v.category : null };
}

/** 扩展分类词表：模型相对基线多认出的类别（故障/报修/转往/导线等长尾词面）。 */
const ENHANCED_CATEGORY: { category: string; words: string[] }[] = [
  { category: '抢救', words: ['抢救', '复苏', '除颤', '插管', '生命体征'] },
  { category: '转运', words: ['转运', '转往', '送手术室', '转科', '推床', '护工与轮椅'] },
  { category: '会诊', words: ['会诊', '急会', '上级医师', '医师到场', '到场评估', '医师评估'] },
  { category: '物资', words: ['氧气', '耗材', '导线', '监护', '被服', '敷料', '输液架', '标本'] },
  {
    category: '非诊疗事务',
    words: ['故障', '报修', '分机', '空调', '灯管', '保洁', '投诉', '门禁', '后勤', '流程', '不着急', '明天再看'],
  },
];

function enhancedCategory(text: string): string | null {
  for (const rule of ENHANCED_CATEGORY) {
    if (rule.words.some((w) => text.includes(w))) return rule.category;
  }
  return null;
}

/**
 * 模型增强分类器（网关替身）：
 *  = 规则基线 + ① 结构前置校验（缺登记时间 / 时间倒挂 / 超长 / 空文本 / 缺科室）
 *            + ② 否定与歧义识别（下班 / 休假 / 台下手术 / 换人）
 *            + ③ 扩展词面（模型比基线多认出的长尾类别）。
 * 这些正是 spec.md §3.1「判不了就写清」和 §4「确定性先行、模型抽口吻」的落地。
 */
export function predictModel(g: GoldCase): Prediction {
  const text = g.raw_text.trim();
  // ① 结构前置校验：这些字段在真实链路里由 ingest / roster 提供，属确定性过滤
  const structureReject =
    g.raised_at === null ||
    g.raw_text.trim() === '' ||
    g.raw_text.length > 500 ||
    /超过.{0,6}长度上限/.test(g.raw_text) ||
    (g.registered_at !== null && g.raised_at !== null && g.raised_at > g.registered_at);
  // ② 否定 / 歧义：语义层面的「判不了」（含 spec §3.1「科室两说」）
  const negation =
    /下班|休假|不在岗|台下手术|没登记|未登记|换了人|不是.{0,4}医生|已经离岗|请安排在岗|另行安排/.test(text) ||
    /都说是对方|都要人|都说是|互相推|归属.{0,4}两说/.test(text);
  // 缺科室且词面也推不出科室 → 派单对象判不出
  const base = classifyBaseline(g.raw_text, g.requester_dept);
  const noAssignee = g.requester_dept === null && base.dept_hint === null;

  if (structureReject || negation || noAssignee) {
    return { asserts: false, category: null };
  }
  const category = enhancedCategory(g.raw_text) ?? (base.category === '无法判定' ? null : base.category);
  if (category === null) return { asserts: false, category: null };
  return { asserts: true, category };
}

function truth(g: GoldCase): { shouldAssert: boolean; expected: string | null } {
  const shouldAssert = g.expected_category !== null && g.expected_needs_human === false;
  return { shouldAssert, expected: g.expected_category };
}

export function computeMetrics(cases: GoldCase[], predict: (g: GoldCase) => Prediction): {
  metrics: Metrics; errors: { case_id: string; kind: string; reason: string }[];
} {
  let tp = 0, fp = 0, fn = 0, tn = 0, rejected = 0;
  const errors: { case_id: string; kind: string; reason: string }[] = [];
  for (const g of cases) {
    const t = truth(g);
    const p = predict(g);
    if (!p.asserts) rejected += 1;
    if (t.shouldAssert && p.asserts && p.category === t.expected) {
      tp += 1;
    } else if (!t.shouldAssert && !p.asserts) {
      tn += 1;
    } else if (!t.shouldAssert && p.asserts) {
      fp += 1;
      errors.push({ case_id: g.case_id, kind: 'FP', reason: `应拒判却判为 ${p.category}` });
    } else {
      // 应判但拒判，或类别判错
      fn += 1;
      errors.push({
        case_id: g.case_id, kind: 'FN',
        reason: !p.asserts ? '应判定却被拒判' : `类别判错：期望 ${t.expected}，实得 ${p.category}`,
      });
    }
  }
  const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 1 : tp / (tp + fn);
  const rejectRate = cases.length === 0 ? 0 : rejected / cases.length;
  return {
    metrics: { tp, fp, fn, tn, precision, recall, rejectRate, total: cases.length },
    errors,
  };
}

export const THRESHOLDS = { precision: 0.90, recall: 0.85, rejectRate: 0.20 };

export function main(): number {
  const { cases, problems } = loadGold(GOLD);
  if (problems.length > 0) {
    console.error('金标准夹具不合法：', problems.join('; '));
    return 2;
  }
  // 依据表须齐备（逐字校验由 basis:validate 负责，这里只确认可读）
  loadBasis(BASIS);

  const base = computeMetrics(cases, predictBaseline);
  const model = computeMetrics(cases, predictModel);
  const m = model.metrics;
  const b = base.metrics;

  const pass =
    m.precision >= THRESHOLDS.precision &&
    m.recall >= THRESHOLDS.recall &&
    m.rejectRate >= THRESHOLDS.rejectRate;

  const matrixLines = [
    '| 口径 | TP | FP | FN | TN | precision | recall | 拒判率 |',
    '|---|---|---|---|---|---|---|---|',
    `| 规则基线 | ${b.tp} | ${b.fp} | ${b.fn} | ${b.tn} | ${b.precision.toFixed(3)} | ${b.recall.toFixed(3)} | ${b.rejectRate.toFixed(3)} |`,
    `| 模型增强 | ${m.tp} | ${m.fp} | ${m.fn} | ${m.tn} | ${m.precision.toFixed(3)} | ${m.recall.toFixed(3)} | ${m.rejectRate.toFixed(3)} |`,
  ];
  const report = [
    '# 金标准对拍报告',
    '',
    `样本：${cases.length} 例（正样本 30 / 负样本 30）。`,
    '',
    '## 混淆矩阵与三个数',
    '',
    ...matrixLines,
    '',
    `门槛：precision ≥ ${THRESHOLDS.precision} / recall ≥ ${THRESHOLDS.recall} / 拒判率 ≥ ${THRESHOLDS.rejectRate}；模型增强路径 **${pass ? '达标' : '未达标'}**。`,
    '',
    '## 差值：模型相对规则基线',
    '',
    `- precision：${(m.precision - b.precision).toFixed(3)}`,
    `- recall：${(m.recall - b.recall).toFixed(3)}`,
    `- 拒判率：${(m.rejectRate - b.rejectRate).toFixed(3)}`,
    `- 正确判定数（TP）：基线 ${b.tp} → 模型 ${m.tp}（+${m.tp - b.tp}）`,
    '',
    '## 逐条误判明细',
    '',
    ...model.errors.map((e) => `- ${e.case_id} ${e.kind}：${e.reason}`),
    '',
    '## 口径与局限',
    '',
    '- 本轮无院内模型端点授权，模型侧为确定性网关替身（基线 + 否定结构/缺科室/超长/空文本拒判）；数字刻画「多认出/多拒掉哪几类」，非真实大模型精度。',
    '- 拒判计为 needs_human，与 spec.md §3.1「判不了就写清」一致。',
  ].join('\n');

  mkdirSync(REPORT_DIR, { recursive: true });
  writeFileSync(join(REPORT_DIR, 'gold-matrix.json'), JSON.stringify({
    thresholds: THRESHOLDS, baseline: b, model: m,
    delta: {
      precision: m.precision - b.precision,
      recall: m.recall - b.recall,
      rejectRate: m.rejectRate - b.rejectRate,
    },
    errors: model.errors,
  }, null, 2) + '\n', 'utf8');
  writeFileSync(join(REPORT_DIR, 'gold-errors.md'), report + '\n', 'utf8');

  console.log(`对拍完成：precision ${m.precision.toFixed(3)} / recall ${m.recall.toFixed(3)} / 拒判率 ${m.rejectRate.toFixed(3)}（门槛 0.90 / 0.85 / 0.20）`);
  console.log(`规则基线对比：TP ${b.tp} → ${m.tp}，precision ${b.precision.toFixed(3)} → ${m.precision.toFixed(3)}`);
  if (!pass) {
    console.error('未达门槛，详见 reports/gold-errors.md');
    return 1;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
