/**
 * 在岗容量统计（task 20）：每班每岗在岗容量 = capacity 求和 − 已派计数。
 * 轮转派单前面用它过滤「还有容量」的岗位。
 */
import type { RosterSlot } from '../ingest/types.ts';

export interface CapacityEntry {
  post: string;
  staff_id: string;
  capacity: number;
  assigned: number;
  remaining: number;
}

/** 按 post 统计剩余容量；已派计数来自 state.json（按 staff_id 累计）。 */
export function capacityByPost(
  slots: RosterSlot[],
  assignedByStaff: Record<string, number> = {},
): CapacityEntry[] {
  const merged = new Map<string, CapacityEntry>();
  for (const s of slots) {
    if (s.off_duty) continue;
    const key = `${s.post}\u0000${s.staff_id}`;
    const cur = merged.get(key) ?? {
      post: s.post, staff_id: s.staff_id, capacity: 0, assigned: 0, remaining: 0,
    };
    cur.capacity += s.capacity;
    merged.set(key, cur);
  }
  for (const [key, entry] of merged) {
    entry.assigned = assignedByStaff[entry.staff_id] ?? 0;
    entry.remaining = Math.max(0, entry.capacity - entry.assigned);
    merged.set(key, entry);
  }
  return [...merged.values()];
}

/** 某岗位还有容量的在岗人 staff_id 列表（按 capacity 降序，稳定排序）。 */
export function staffWithCapacity(
  entries: CapacityEntry[],
  post: string,
): string[] {
  return entries
    .filter((e) => e.post === post && e.remaining > 0)
    .sort((a, b) => b.remaining - a.remaining || a.staff_id.localeCompare(b.staff_id))
    .map((e) => e.staff_id);
}
