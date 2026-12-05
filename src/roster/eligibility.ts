/**
 * 资质与通讯判定（task 20）：R-P1-04 / 05
 * - R-P1-04 候选集过滤：practicing_org == 本机构，或同岗位存在本机构执业者同岗；
 *   off_duty=true 一律剔除。
 * - R-P1-05 联系方式为空 → 标「仅电话通知」并从自动派单候选集剔除，不猜联系方式。
 */
import type { RosterSlot } from '../ingest/types.ts';

export interface EligibilityResult {
  /** 可自动派单候选 */
  candidates: RosterSlot[];
  /** 因资质/离岗被剔除 */
  excluded: { slot: RosterSlot; reason: string }[];
  /** 联系方式缺失，仅电话通知（不进候选） */
  phoneOnly: RosterSlot[];
}

/** 本机构名（院内可配，默认「本院」；不外显为制度条款）。 */
export const DEFAULT_LOCAL_ORG = '本院';

/** 同岗位是否存在本机构执业者同岗（R-P1-04 的「或」分支）。 */
function hasLocalPeerSamePost(slot: RosterSlot, all: RosterSlot[], localOrg: string): boolean {
  return all.some(
    (s) => s.staff_id !== slot.staff_id && s.post === slot.post && s.practicing_org === localOrg && !s.off_duty,
  );
}

/** 资质与通讯过滤；返回候选集与逐条剔除原因（不静默）。 */
export function filterEligible(
  slots: RosterSlot[],
  localOrg: string = DEFAULT_LOCAL_ORG,
): EligibilityResult {
  const candidates: RosterSlot[] = [];
  const excluded: { slot: RosterSlot; reason: string }[] = [];
  const phoneOnly: RosterSlot[] = [];

  for (const s of slots) {
    if (s.off_duty) {
      excluded.push({ slot: s, reason: '离岗（off_duty=true），一律剔除' });
      continue;
    }
    const isLocal = s.practicing_org === localOrg;
    const peerLocal = hasLocalPeerSamePost(s, slots, localOrg);
    if (!isLocal && !peerLocal) {
      excluded.push({ slot: s, reason: `非本机构执业（${s.practicing_org}）且同岗无本机构执业者，不得单独值班` });
      continue;
    }
    if (s.contact === null || s.contact.trim() === '') {
      phoneOnly.push(s);
      continue; // R-P1-05：仅电话通知，不进自动派单
    }
    candidates.push(s);
  }
  return { candidates, excluded, phoneOnly };
}
