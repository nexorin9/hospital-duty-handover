/**
 * 值班表覆盖判定（task 6）：R-P1-01 / 02 / 03
 * - R-P1-01 四类岗位（临床/医技/护理/后勤）各 ≥1 在班 → 通过，缺类 → coverage_gap
 * - R-P1-02 存在 post=总值班 → 通过；缺失 → no_duty_officer，阻断本班派单
 * - R-P1-03 时刻 t 在班次窗口内且该岗位有在岗人 → covered；否则 coverage_gap
 */
import type { RosterSlot } from '../ingest/types.ts';
import { parseLocal } from '../time.ts';
import { DEPT_GROUPS, groupOf, slotsForShift, type DeptGroup } from './load.ts';

export interface CoverageResult {
  /** R-P1-01 四类覆盖 */
  groups: Record<DeptGroup, number>;
  /** 缺的类别（R-P1-01） */
  groupGaps: DeptGroup[];
  /** 是否有总值班（R-P1-02） */
  hasDutyOfficer: boolean;
  /** 阻断派单的原因码（缺总值班） */
  blockingCode: 'no_duty_officer' | null;
  /** R-P1-03 指定时刻在岗判定 */
  atTime: { covered: boolean; gaps: string[] };
}

/** 在岗 = 非 off_duty。 */
function onDuty(slot: RosterSlot): boolean {
  return !slot.off_duty;
}

/** 总值班岗判定（R-P1-02）：post 含「总值班」且非离岗。 */
export function hasDutyOfficer(slots: RosterSlot[]): boolean {
  return slots.some((s) => onDuty(s) && s.post.includes('总值班'));
}

/** 四类覆盖判定（R-P1-01）。 */
export function coverageGroups(slots: RosterSlot[]): { groups: Record<DeptGroup, number>; gaps: DeptGroup[] } {
  const groups = Object.fromEntries(DEPT_GROUPS.map((g) => [g, 0])) as Record<DeptGroup, number>;
  for (const s of slots.filter(onDuty)) {
    groups[groupOf(s).group] += 1;
  }
  const gaps = DEPT_GROUPS.filter((g) => groups[g] === 0);
  return { groups, gaps };
}

/** R-P1-03：时刻 t 落在班次窗口内且该岗位有在岗人。 */
export function coverageAt(slots: RosterSlot[], atIso: string): { covered: boolean; gaps: string[] } {
  const t = parseLocal(atIso.replace('T', ' ').replace('+08:00', ''));
  const gaps: string[] = [];
  if (!t) return { covered: false, gaps: ['时刻无法解析'] };
  for (const s of slots) {
    const start = parseLocal(s.start_at.replace('T', ' ').replace('+08:00', ''));
    const end = parseLocal(s.end_at.replace('T', ' ').replace('+08:00', ''));
    if (!start || !end) {
      gaps.push(`${s.post}@${s.staff_id} 班次窗口无法解析`);
      continue;
    }
    const inWindow = t >= start && t < end;
    if (!inWindow || !onDuty(s)) {
      gaps.push(`${s.post}@${s.staff_id} 在时刻 ${atIso} 不在岗或窗口外`);
    }
  }
  return { covered: gaps.length === 0, gaps };
}

/** 综合覆盖判定；缺总值班则 blockingCode=no_duty_officer（阻断派单入口）。 */
export function evaluateCoverage(allSlots: RosterSlot[], shiftCode: string, atIso: string): CoverageResult {
  const slots = slotsForShift(allSlots, shiftCode);
  const { groups, gaps: groupGaps } = coverageGroups(slots);
  const duty = hasDutyOfficer(slots);
  return {
    groups, groupGaps,
    hasDutyOfficer: duty,
    blockingCode: duty ? null : 'no_duty_officer',
    atTime: coverageAt(slots, atIso),
  };
}
