/**
 * 值班表装载（task 6）：来源为只读视图结果或 roster.csv 文件投递。
 * 岗位四类分组（临床/医技/护理/后勤），供覆盖判定使用。
 */
import { readFileSync } from 'node:fs';
import type { RosterSlot } from '../ingest/types.ts';
import { parseCsv } from '../ingest/csv-file.ts';

/** 岗位 → 四类分组。制度要求四类各有 ≥1 岗位在班（R-P1-01）。 */
export const DEPT_GROUPS = ['临床', '医技', '护理', '后勤'] as const;
export type DeptGroup = (typeof DEPT_GROUPS)[number];

export const POST_TO_GROUP: Record<string, DeptGroup> = {
  总值班: '临床', 医疗总值班: '临床', 护理总值班: '护理',
  主诊: '临床', 医师: '临床', 住院医师: '临床', 主治医师: '临床', 副主任医师: '临床',
  会诊医师: '临床', 急诊医师: '临床',
  护士: '护理', 护士长: '护理', 责任护士: '护理',
  检验: '医技', 影像: '医技', 放射: '医技', 超声: '医技', 药剂: '医技', 输血: '医技',
  后勤: '后勤', 维修: '后勤', 保洁: '后勤', 安保: '后勤', 陪护: '后勤',
};

/** 由部门编码或岗位名推断四类分组；认不出归「临床」并留痕（不静默）。 */
export function groupOf(slot: RosterSlot): { group: DeptGroup; guessed: boolean } {
  for (const [post, group] of Object.entries(POST_TO_GROUP)) {
    if (slot.post.includes(post)) return { group, guessed: false };
  }
  if (/检验|影像|放射|超声|病理|药剂|输血/.test(slot.dept_code)) return { group: '医技', guessed: true };
  if (/护理|病房/.test(slot.dept_code)) return { group: '护理', guessed: true };
  if (/后勤|总务|保卫|设备/.test(slot.dept_code)) return { group: '后勤', guessed: true };
  return { group: '临床', guessed: true };
}

const ROSTER_HEADER = ['dept_code', 'post', 'staff_id', 'shift_code', 'start_at', 'end_at', 'practicing_org', 'off_duty', 'capacity', 'contact'];

/** 从 roster.csv 读值班表（列名与 RosterSlot 一致，缺列报可读错误）。 */
export function loadRosterCsv(path: string): RosterSlot[] {
  const parsed = parseCsv(readFileSync(path, 'utf8'));
  const missing = ROSTER_HEADER.filter((h) => !parsed.header.includes(h));
  if (missing.length > 0) {
    throw new Error(`roster.csv 缺列：${missing.join('、')}；实际表头：${parsed.header.join('、')}`);
  }
  const idx = Object.fromEntries(ROSTER_HEADER.map((h) => [h, parsed.header.indexOf(h)]));
  return parsed.rows.map((r) => ({
    dept_code: r[idx.dept_code!] ?? '', post: r[idx.post!] ?? '', staff_id: r[idx.staff_id!] ?? '',
    shift_code: r[idx.shift_code!] ?? '', start_at: r[idx.start_at!] ?? '', end_at: r[idx.end_at!] ?? '',
    practicing_org: r[idx.practicing_org!] ?? '',
    off_duty: ['true', '1', '是', 'y'].includes((r[idx.off_duty!] ?? '').toLowerCase()),
    capacity: Number(r[idx.capacity!] ?? 0),
    contact: r[idx.contact!] || null,
  }));
}

/** 过滤出某个班次的值班表行。 */
export function slotsForShift(slots: RosterSlot[], shiftCode: string): RosterSlot[] {
  return slots.filter((s) => s.shift_code === shiftCode);
}
