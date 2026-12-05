/**
 * 规则基线分类器（确定性，不下模型）：模型不可达时的兜底，也是模型结果的硬过滤层。
 * 只做「词面可判定」的归类：类别 / 紧急度 / 请求科室。
 * 判不出来的老实标「无法判定」，不硬猜。
 */

import type { Category, Urgency } from '../ingest/types.ts';

export interface BaselineVerdict {
  category: Category;
  urgency: Urgency;
  dept_hint: string | null;
  /** 命中的关键词，写进运行日志便于人工复核 */
  hits: string[];
}

const CATEGORY_RULES: { category: Category; words: string[] }[] = [
  { category: '抢救', words: ['抢救', '复苏', '除颤', '插管'] },
  { category: '转运', words: ['转运', '送手术室', '转科', '抬到', '推床', '送检'] },
  { category: '会诊', words: ['会诊', '急会', '上级医师', '医师到场', '到场评估'] },
  { category: '物资', words: ['血', '氧气', '耗材', '药', '敷料', '纱布', '轮椅', '被服', '输液架'] },
  {
    category: '非诊疗事务',
    words: ['空调', '灯管', '保洁', '陪护', '投诉', '门禁', '维修', '网络', '电话费'],
  },
];

const URGENCY_CRITICAL = [
  '急危重',
  '危急',
  '濒危',
  '心跳骤停',
  '大出血',
  '呼吸困难',
  '意识不清',
  '抽搐',
  '休克',
  '昏迷',
];

/** 科室简称 → 规范科室名。 */
export const DEPT_ALIASES: Record<string, string> = {
  心内: '心内科',
  心外: '心外科',
  胸外: '胸外科',
  普外: '普外科',
  神内: '神经内科',
  神外: '神经外科',
  呼吸: '呼吸内科',
  消化: '消化内科',
  肾内: '肾内科',
  内分泌: '内分泌科',
  血液: '血液科',
  肿瘤: '肿瘤科',
  急诊: '急诊科',
  骨科: '骨科',
  普儿: '儿科',
  儿科: '儿科',
  妇产: '妇产科',
  眼科: '眼科',
  耳鼻喉: '耳鼻咽喉科',
  口腔: '口腔科',
  皮肤: '皮肤科',
  麻醉: '麻醉科',
  重症: '重症医学科',
  ICU: '重症医学科',
  手术室: '手术室',
  检验: '检验科',
  影像: '放射科',
  放射: '放射科',
  超声: '超声科',
  病理: '病理科',
  药剂: '药剂科',
  输血: '输血科',
  康复: '康复医学科',
  营养: '营养科',
  烧伤: '烧伤整形科',
  感染: '感染科',
  肾透: '血液净化中心',
};

/** 「急」不能把「急诊科」当成急：只有不是「急诊」的急才算急。 */
function hasUrgentWord(text: string): boolean {
  return /急(?!诊)/.test(text) || text.includes('加急') || text.includes('尽快');
}

export function classifyBaseline(rawText: string, requesterDept: string | null): BaselineVerdict {
  const hits: string[] = [];

  let category: Category = '无法判定';
  for (const rule of CATEGORY_RULES) {
    const hit = rule.words.find((w) => rawText.includes(w));
    if (hit) {
      category = rule.category;
      hits.push(`${rule.category}:${hit}`);
      break;
    }
  }

  let urgency: Urgency = '普通';
  const critical = URGENCY_CRITICAL.find((w) => rawText.includes(w));
  if (critical) {
    urgency = '急危重';
    hits.push(`急危重:${critical}`);
  } else if (hasUrgentWord(rawText)) {
    urgency = '急';
    hits.push('急:急');
  } else if (category === '抢救') {
    // 类别已判为抢救：按「急」处理，但不由词面断定「急危重」（后者须人工确认）
    urgency = '急';
    hits.push('急:类别=抢救');
  }

  let deptHint: string | null = null;
  const aliasHit = Object.keys(DEPT_ALIASES)
    .sort((a, b) => b.length - a.length)
    .find((alias) => rawText.includes(alias));
  if (aliasHit) {
    deptHint = DEPT_ALIASES[aliasHit] as string;
    hits.push(`科室:${aliasHit}→${deptHint}`);
  } else if (requesterDept) {
    deptHint = requesterDept;
  }

  return { category, urgency, dept_hint: deptHint, hits };
}
