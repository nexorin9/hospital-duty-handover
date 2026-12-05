/**
 * 生成「真实形态」值班登记样例：inbox/2026-11-18-夜/requests.csv
 *
 * 形态要点（对应纸质值班本转录 + 科室群导出的真实混合体）：
 * - 表头是中文列名：登记时间 / 来源 / 科室 / 事项 / 原文
 * - 15 条登记，其中 3 条异常：① 缺列 1 条 ② 时间倒挂 1 条 ③ GB18030 编码行 1 条
 * - 第 15 条整行按 GB18030 编码（Node 无 GB18030 编码器，用 iconv-lite 处理），
 *   与其余 UTF-8 行混在同一文件里——这正是值班本转录件的常态。
 *
 * 重跑：node scripts/make-sample.ts（输出逐字节一致）
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import iconv from 'iconv-lite';

export const SAMPLE_HEADER = ['登记时间', '来源', '科室', '事项', '原文'] as const;

export interface SampleRow {
  /** CSV 原文（未编码）；字段数不足即为「缺列」样例 */
  fields: string[];
  /** 该行按何种编码落盘 */
  encoding: 'utf-8' | 'gb18030';
  /** 期望的脏行错误码（干净行为空） */
  expectIssue?: string;
}

/** 夜班窗口：2026-11-18 20:00 ~ 2026-11-19 08:00 */
export const SAMPLE_ROWS: SampleRow[] = [
  {
    fields: ['2026-11-18 20:35', '电话', '心内科', '急会诊', '心内科夜间会诊申请，值班医师电话呼到，请尽快到场评估'],
    encoding: 'utf-8',
  },
  {
    fields: ['2026-11-18 21:10', '纸质', '骨科', '物资', '骨科申请被服与拐杖各两套，夜间补充到病区'],
    encoding: 'utf-8',
  },
  {
    fields: ['2026-11-18 21:40', 'OA', '急诊科', '抢救', '急诊抢救床位需要备用氧气与监护仪接线，值班医护已在位'],
    encoding: 'utf-8',
  },
  {
    fields: ['2026-11-18 22:05', '科室群', '普外科', '会诊', '普外科术后患者夜间需要上级医师到场查看，主任在台下手术'],
    encoding: 'utf-8',
  },
  {
    fields: ['2026-11-18 22:30', '电话', '呼吸内科', '抢救', '呼吸内科患者夜间呼吸困难加重，已启动抢救预案，需要绿色通道支援'],
    encoding: 'utf-8',
  },
  {
    fields: ['2026-11-18 23:15', '纸质', '肾内科', '会诊', '肾内科夜间提交会诊申请，请肾内科医师评估，请求支持'],
    encoding: 'utf-8',
  },
  {
    fields: ['2026-11-18 23:50', '电话', '儿科', '非诊疗事务', '儿科夜间空调不制冷，患儿家属反复投诉已记录'],
    encoding: 'utf-8',
  },
  {
    fields: ['2026-11-19 00:20', '科室群', '重症医学科', '转运', '重症医学科患者需转往手术室，请协调护工与推床'],
    encoding: 'utf-8',
  },
  {
    fields: ['2026-11-19 00:45', 'OA', '胸外科', '会诊', '胸外科夜间会诊申请，术后需上级医师给出意见'],
    encoding: 'utf-8',
  },
  {
    fields: ['2026-11-19 01:30', '电话', '眼科', '物资', '眼科申请纱布与眼药水一批，明晨查房前送到'],
    encoding: 'utf-8',
  },
  {
    fields: ['2026-11-19 02:10', '纸质', '神经内科', '会诊', '神经内科夜间会诊申请，患者意识较前清楚，请求医师评估'],
    encoding: 'utf-8',
  },
  {
    fields: ['2026-11-19 03:40', '科室群', '肿瘤科', '非诊疗事务', '肿瘤科夜间办公区网络不通，影响护士站交班记录整理'],
    encoding: 'utf-8',
  },
  {
    // 异常①：缺列（只有 4 个字段，表头 5 个）
    fields: ['2026-11-19 04:05', '电话', '心外科', '会诊'],
    encoding: 'utf-8',
    expectIssue: 'ROW_FIELD_MISSING',
  },
  {
    // 异常②：时间倒挂（原文所述事件时刻 05:30 晚于登记时刻 04:50）
    fields: [
      '2026-11-19 04:50',
      '纸质',
      '骨科',
      '会诊',
      '骨科夜间会诊申请，患者伤口渗血，凌晨 05:30 需医师再次查看',
    ],
    encoding: 'utf-8',
    expectIssue: 'TIME_REVERSED',
  },
  {
    // 异常③：整行 GB18030 编码（含 GBK 生僻字），与其余 UTF-8 行混编
    fields: [
      '2026-11-19 05:20',
      '纸质',
      '麻醉科',
      '会诊',
      '麻醉科夜间会诊申请，值班医师㑇某已被呼叫，需麻醉科到场评估',
    ],
    encoding: 'gb18030',
  },
];

function csvLine(fields: string[]): string {
  return fields
    .map((f) => (/[",\n]/.test(f) ? `"${f.replace(/"/g, '""')}"` : f))
    .join(',');
}

/** 拼出样例文件的字节内容（UTF-8 行 + GB18030 行）。 */
export function buildSampleBytes(): Buffer {
  const chunks: Buffer[] = [];
  const headerLine = `${csvLine([...SAMPLE_HEADER])}\n`;
  chunks.push(Buffer.from(headerLine, 'utf8'));
  for (const row of SAMPLE_ROWS) {
    const text = `${csvLine(row.fields)}\n`;
    chunks.push(
      row.encoding === 'gb18030' ? iconv.encode(text, 'gb18030') : Buffer.from(text, 'utf8'),
    );
  }
  return Buffer.concat(chunks);
}

/** 写出样例文件。 */
export function writeSample(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildSampleBytes());
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`;

if (invokedDirectly) {
  const target = process.argv[2] ?? join('inbox', '2026-11-18-夜', 'requests.csv');
  writeSample(target);
  const abnormal = SAMPLE_ROWS.filter((r) => r.expectIssue || r.encoding === 'gb18030').length;
  console.log(`已生成值班登记样例：${target}`);
  console.log(
    `数据行 ${SAMPLE_ROWS.length} 条，其中异常行 ${abnormal} 条` +
      `（缺列 1 / 时间倒挂 1 / GB18030 编码 1）`,
  );
}
