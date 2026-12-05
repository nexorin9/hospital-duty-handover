/**
 * 时限与跨班移交状态机（task 9/25/10/26/27/28/32）
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import type { DutyRequest } from '../src/ingest/types.ts';
import { loadBasis } from '../src/rules/loader.ts';
import { loadThresholds, firstResponseMinutes } from '../src/sla/thresholds.ts';
import { evaluateBreach, unansweredList } from '../src/sla/escalate.ts';
import { transition, handoverBatch, isOpen } from '../src/handover/state-machine.ts';
import { checkDualSignature } from '../src/handover/signature.ts';
import { markBedside, partitionBedside } from '../src/handover/bedside.ts';
import { buildEntry, elapsedMs, DEFAULT_HANDOVER_FIELDS, pendingTopics } from '../src/handover/entry.ts';
import { emptyState } from '../src/state/store.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const BASIS = loadBasis(join(ROOT, 'rules', 'basis.yaml'));
const TH = loadThresholds(BASIS);

function req(no: string, over: Partial<DutyRequest> = {}): DutyRequest {
  return {
    request_no: no, channel: 'phone', raised_at: '2026-11-18T21:00:00+08:00', raw_text: '会诊',
    requester_dept: '心内科', category: '会诊', urgency: '急', dept_hint: '心内科',
    basis_refs: [], status: 'open', assignee: 'S1', handover_from: null, handover_to: null,
    source_ref: 't', ingested_via: 'file', flags: [], idempotency_key: `k-${no}`, ...over,
  };
}

test('阈值只从依据表读取：急 10 分钟 / 普通 1440 分钟', () => {
  assert.equal(TH.firstResponse.minutes, 10);
  assert.equal(TH.nextResponse.minutes, 1440);
  assert.equal(TH.firstResponse.rule_id, 'R-P1-09');
  assert.equal(firstResponseMinutes(TH, '急'), 10);
  assert.equal(firstResponseMinutes(TH, '普通'), 1440);
  assert.equal(TH.beforeHandover.mode, 'shift_end');
});
test('10 分钟整点不算破线，超过才算', () => {
  const r = req('R1', { urgency: '急' });
  const exact = evaluateBreach(r, TH, '2026-11-18T21:10:00+08:00');
  assert.equal(exact.breached, false);
  const over = evaluateBreach(r, TH, '2026-11-18T21:11:00+08:00');
  assert.equal(over.breached, true);
  assert.equal(over.overMinutes, 1);
  assert.equal(over.escalation, 'to_duty_officer');
});
test('24 小时整点与跨班次边界（23:50 提出 / 00:10 交班）', () => {
  const normal = req('R2', { urgency: '普通', raised_at: '2026-11-18T23:50:00+08:00' });
  const at24h = evaluateBreach(normal, TH, '2026-11-19T23:50:00+08:00');
  assert.equal(at24h.breached, false);
  const crossShift = evaluateBreach(normal, TH, '2026-11-19T00:10:00+08:00');
  assert.equal(crossShift.breached, false);
  const offHours = evaluateBreach(req('R3', { urgency: '急', raised_at: '2026-11-19T07:55:00+08:00' }), TH, '2026-11-19T08:10:00+08:00');
  assert.equal(offHours.breached, true);
});

test('未首响清单按超限倒序、急危重绿通置顶、仅电话通知仍进清单', () => {
  const r1 = req('R1', { urgency: '急', raised_at: '2026-11-18T21:00:00+08:00' });
  const r2 = req('R2', { urgency: '急', raised_at: '2026-11-18T20:30:00+08:00' });
  const critical = req('RC', { urgency: '急危重', raised_at: '2026-11-18T21:05:00+08:00' });
  const phone = req('RP', { urgency: '急', raised_at: '2026-11-18T20:00:00+08:00', flags: ['phone_only'] });
  const { entries } = unansweredList([r1, r2, critical, phone], TH, '2026-11-18T21:20:00+08:00');
  assert.equal(entries[0]?.request_no, 'RC');
  assert.equal(entries[0]?.greenChannel, true);
  const nonGreen = entries.filter((e) => !e.greenChannel);
  assert.equal(nonGreen[0]?.request_no, 'RP');
  assert.ok(entries.some((e) => e.phoneOnly));
});

test('合法路径全链 + 非法转换拒绝且不写盘', () => {
  let st = emptyState();
  st = { ...st, status: { R1: 'open' } };
  const a = transition(st, 'R1', 'assigned', 't1');
  assert.equal(a.ok, true);
  const b = transition(a.state, 'R1', 'acknowledged', 't2');
  assert.equal(b.ok, true);
  const before = JSON.stringify(b.state);
  const illegal = transition(b.state, 'R1', 'open', 't3');
  assert.equal(illegal.ok, false);
  assert.equal(JSON.stringify(illegal.state), before, '非法迁移不写盘');
});
test('移交链只增不改 + 班次切换整体移交', () => {
  let st = emptyState();
  st = { ...st, status: { R1: 'assigned', R2: 'assigned' } };
  const beforeChainLen = st.chain.length;
  const h = handoverBatch(st, ['R1', 'R2'], '交班人', '接班人', 't');
  assert.equal(h.ok, true);
  assert.equal(h.state.chain.length, beforeChainLen + 2);
  assert.equal(h.state.status.R1, 'handed_over');
  assert.equal(h.state.chain[0]?.from, '交班人');
  assert.equal(isOpen('closed'), false);
  assert.equal(isOpen('handed_over'), true);
});

test('四类签名用例：缺交 / 缺接 / 皆缺 / 同一人', () => {
  assert.equal((checkDualSignature({ handoverFrom: '', handoverTo: 'B' }) as { code: string }).code, 'missing_signature');
  assert.equal((checkDualSignature({ handoverFrom: 'A', handoverTo: '' }) as { code: string }).code, 'missing_signature');
  assert.equal((checkDualSignature({ handoverFrom: '', handoverTo: '' }) as { code: string }).code, 'missing_signature');
  assert.equal((checkDualSignature({ handoverFrom: 'A', handoverTo: 'A' }) as { code: string }).code, 'ambiguous_signature');
  assert.equal(checkDualSignature({ handoverFrom: 'A', handoverTo: 'B' }).ok, true);
});

test('床旁交班分区：急危重/四级手术入床旁区且置顶，普通区不含', () => {
  const a = req('A', { urgency: '急危重' });
  const b = req('B', { raw_text: '四级手术当日患者交班', category: '抢救' });
  const c = req('C', { urgency: '普通' });
  assert.equal(markBedside(a).bedside, true);
  assert.equal(markBedside(b).bedside, true);
  assert.equal(markBedside(c).bedside, false);
  const { bedside, regular } = partitionBedside([c, a, b]);
  assert.equal(bedside.length, 2);
  assert.equal(regular.length, 1);
  assert.ok(!regular.some((r) => r.request_no === 'A'));
});

test('专册条目：已耗时计算、缺字段 needs_human、经验推断项不外显', () => {
  assert.equal(elapsedMs('2026-11-18T21:00:00+08:00', '2026-11-18T22:12:00+08:00'), 72 * 60_000);
  const r = req('R1', { handover_from: 'A', handover_to: 'B', basis_refs: [{ rule_id: 'R-P1-09', clause: '三(2)-2', quote: 'x' }] });
  const { entry, missingFields } = buildEntry(r, '2026-11-18T22:00:00+08:00');
  assert.equal(entry.elapsed_ms, 60 * 60_000);
  assert.deepEqual(missingFields, []);
  assert.ok(DEFAULT_HANDOVER_FIELDS.includes('elapsed'));
  const topics = pendingTopics(join(ROOT, 'rules', 'pending.json'));
  assert.ok(topics.length > 0);
  assert.ok(!DEFAULT_HANDOVER_FIELDS.some((f) => topics.some((t) => t.includes(f))));
});
