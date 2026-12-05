/**
 * 跨班双签硬阻断（task 26，R-P1-08）：
 * - handover_from 与 handover_to 均非空才允许置 handed_over；
 * - 任一为空 → 状态停在 assigned，报 missing_signature，该条无 handed_over 标记；
 * - 同一人既交又接 → 报 ambiguous_signature 并拒绝。
 */
export interface SignatureInput {
  handoverFrom: string | null;
  handoverTo: string | null;
}

export type SignatureCheck =
  | { ok: true }
  | { ok: false; code: 'missing_signature' | 'ambiguous_signature'; reason: string };

/** 双签校验；返回 ok=false 时调用方必须保持状态为 assigned，不写盘。 */
export function checkDualSignature(input: SignatureInput): SignatureCheck {
  const from = (input.handoverFrom ?? '').trim();
  const to = (input.handoverTo ?? '').trim();
  if (from === '' || to === '') {
    const missing = [from === '' ? '交班签字' : '', to === '' ? '接班签字' : ''].filter(Boolean).join('、');
    return {
      ok: false, code: 'missing_signature',
      reason: `缺${missing}（R-P1-08）：交接班内容须由交班与接班人员共同签字，状态停在 assigned`,
    };
  }
  if (from === to) {
    return {
      ok: false, code: 'ambiguous_signature',
      reason: '同一人既交又接，身份歧义，拒绝该次移交（R-P1-08）',
    };
  }
  return { ok: true };
}
