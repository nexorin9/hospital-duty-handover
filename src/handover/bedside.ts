/**
 * 床旁交班单列（task 27，R-P1-06）：
 * category 属四级手术当日或急危重、urgency=急危重 → handover_mode=床旁交班；
 * 导出清单里「床旁交班」独立分区且置顶，不并入普通条目。
 */
import type { DutyRequest } from '../ingest/types.ts';

export interface BedsideMark {
  request_no: string;
  bedside: boolean;
  mode: '床旁交班' | '常规交班';
  reasons: string[];
}

/** 判定一条是否须床旁交班；依据原句来自依据表 R-P1-06（此处只输出标记，条款挂在 basis_refs）。 */
export function markBedside(req: DutyRequest): BedsideMark {
  const reasons: string[] = [];
  const text = `${req.category} ${req.raw_text}`;
  if (req.urgency === '急危重') reasons.push('urgency=急危重');
  if (/四级手术/.test(text)) reasons.push('四级手术当日');
  if (req.category === '抢救') reasons.push('category=抢救');
  const bedside = reasons.length > 0;
  return { request_no: req.request_no, bedside, mode: bedside ? '床旁交班' : '常规交班', reasons };
}

/** 分区：床旁条目单独一区且置顶，普通区不含床旁条目。 */
export function partitionBedside(requests: DutyRequest[]): {
  bedside: DutyRequest[];
  regular: DutyRequest[];
} {
  const bedside: DutyRequest[] = [];
  const regular: DutyRequest[] = [];
  for (const r of requests) {
    (markBedside(r).bedside ? bedside : regular).push(r);
  }
  // 急危重再置顶
  bedside.sort((a, b) => (a.urgency === '急危重' ? -1 : 1) - (b.urgency === '急危重' ? -1 : 1));
  return { bedside, regular };
}
