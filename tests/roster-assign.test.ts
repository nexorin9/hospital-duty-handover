/**
 * 值班表制度判定 + 派单内核（task 6/20/8/23/24/30）
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RosterSlot, DutyRequest } from '../src/ingest/types.ts';
import { evaluateCoverage, hasDutyOfficer, coverageGroups } from '../src/roster/coverage.ts';
import { filterEligible } from '../src/roster/eligibility.ts';
import { capacityByPost, staffWithCapacity } from '../src/roster/capacity.ts';
import { assignRequests } from '../src/assign/engine.ts';
import { deduplicate, AssignLock, assertStateUnchanged } from '../src/assign/idempotency.ts';
import { emptyState, writeState, appendChain } from '../src/state/store.ts';
import { reassignBatch, rejectRequest, returnForRefill, canTransition } from '../src/assign/reassign.ts';
import { buildPlan, applySignoffs } from '../src/assign/confirm.ts';

function slot(over: Partial<RosterSlot> = {}): RosterSlot {
  return {
    dept_code: '心内科', post: '主诊', staff_id: 'S1', shift_code: '夜',
    start_at: '2026-11-18T20:00:00+08:00', end_at: '2026-11-19T08:00:00+08:00',
    practicing_org: '本院', off_duty: false, capacity: 2, contact: '13800000000', ...over,
  };
}

function req(no: string, over: Partial<DutyRequest> = {}): DutyRequest {
  return {
    request_no: no, channel: 'phone', raised_at: '2026-11-18T21:00:00+08:00', raw_text: '会诊',
    requester_dept: '心内科', category: '会诊', urgency: '急', dept_hint: '心内科',
    basis_refs: [], status: 'open', assignee: null, handover_from: null, handover_to: null,
    source_ref: 't', ingested_via: 'file', flags: [], idempotency_key: `k-${no}`, ...over,
  };
}

const FULL_ROSTER = [
  slot({ post: '总值班', staff_id: 'D0', dept_code: '院办' }),
  slot({ post: '主诊', staff_id: 'S1' }),
  slot({ post: '护士', staff_id: 'N1', dept_code: '护理' }),
  slot({ post: '检验', staff_id: 'T1', dept_code: '检验科' }),
  slot({ post: '后勤', staff_id: 'L1', dept_code: '后勤' }),
];

test('R-P1-01 四类覆盖：齐全通过，缺类报 coverage_gap', () => {
  const full = coverageGroups(FULL_ROSTER);
  assert.deepEqual(full.gaps, []);
  const missing = coverageGroups(FULL_ROSTER.filter((s) => s.post !== '后勤'));
  assert.ok(missing.gaps.includes('后勤'));
});
test('R-P1-02 缺总值班 → no_duty_officer 并阻断派单', () => {
  const roster = FULL_ROSTER.filter((s) => !s.post.includes('总值班'));
  assert.equal(hasDutyOfficer(roster), false);
  const result = evaluateCoverage(roster, '夜', '2026-11-18T22:00:00+08:00');
  assert.equal(result.blockingCode, 'no_duty_officer');
});
test('R-P1-03 时刻在岗判定 + 窗口边界（end_at 整点不算在班）', () => {
  const at = evaluateCoverage(FULL_ROSTER, '夜', '2026-11-18T22:00:00+08:00');
  assert.equal(at.atTime.covered, true);
  const boundary = evaluateCoverage(FULL_ROSTER, '夜', '2026-11-19T08:00:00+08:00');
  assert.equal(boundary.atTime.covered, false, 'end_at 整点不在班');
});

test('R-P1-04/05 离岗、非本机构单独值班、联系方式缺失三类过滤', () => {
  const roster = [
    slot({ staff_id: 'A', post: '主诊' }),
    slot({ staff_id: 'B', post: '主诊', off_duty: true }),
    slot({ staff_id: 'C', post: '医师', practicing_org: '外院' }),
    slot({ staff_id: 'D', post: '主诊', contact: null }),
  ];
  const out = filterEligible(roster);
  assert.ok(out.candidates.some((s) => s.staff_id === 'A'));
  assert.ok(out.excluded.some((e) => e.slot.staff_id === 'B' && e.reason.includes('离岗')));
  assert.ok(out.excluded.some((e) => e.slot.staff_id === 'C' && e.reason.includes('非本机构')));
  assert.ok(out.phoneOnly.some((s) => s.staff_id === 'D'));
});
test('容量统计：capacity 求和减已派，按剩余容量排序', () => {
  const entries = capacityByPost([slot({ staff_id: 'S1', capacity: 2 }), slot({ staff_id: 'S2', capacity: 3 })], { S2: 3 });
  const staff = staffWithCapacity(entries, '主诊');
  assert.deepEqual(staff, ['S1']);
});

test('同一输入两次派单结果逐字段相等（可复算）+ 轮转顺序', () => {
  const roster = [slot({ staff_id: 'S1', capacity: 2 }), slot({ staff_id: 'S2', capacity: 2 })];
  const requests = [req('R1'), req('R2'), req('R3'), req('R4')];
  const a = assignRequests(requests, roster, emptyState());
  const b = assignRequests(requests, roster, emptyState());
  assert.deepEqual(a.assignments, b.assignments);
  assert.deepEqual(a.assignments.map((x) => x.assignee), ['S1', 'S2', 'S1', 'S2']);
});
test('候选集为空 → no_assignee 进待人工，不静默丢', () => {
  const requests = [req('R1', { category: '抢救' })];
  const out = assignRequests(requests, [slot({ post: '后勤', staff_id: 'L1' })], emptyState());
  assert.equal(out.assignments.length, 0);
  assert.equal(out.noAssignee[0]?.request_no, 'R1');
});
test('needs_human 条目不自动派单', () => {
  const out = assignRequests([req('R1', { flags: ['needs_human'] })], FULL_ROSTER, emptyState());
  assert.equal(out.assignments.length, 0);
  assert.ok(out.noAssignee[0]?.reason.includes('needs_human'));
});

test('重复投递 3 次 → 只 1 条 fresh，2 条重复', () => {
  const st = emptyState();
  const three = [req('R1'), req('R1'), req('R1')];
  const first = deduplicate(three, st);
  assert.equal(first.fresh.length, 1);
  assert.equal(first.duplicates.length, 2);
});
test('单写者锁：第二个拿锁被拒', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lock-'));
  const lock1 = new AssignLock(dir);
  lock1.acquire();
  const lock2 = new AssignLock(dir);
  assert.throws(() => lock2.acquire(), /另一跑批/);
  lock1.release();
  const ok = new AssignLock(dir);
  ok.acquire();
  ok.release();
});
test('落盘前重读：state 被改动则中止', () => {
  const dir = mkdtempSync(join(tmpdir(), 'state-'));
  const st = emptyState();
  writeState(dir, st);
  const modified = { ...st, version: 2 };
  assert.throws(() => assertStateUnchanged(dir, modified), /被另一进程修改/);
});

test('改派追加一行，历史行逐字段不变', () => {
  let st = emptyState();
  st = appendChain(st, { request_no: 'R1', from: null, to: 'A', at: 't1', clause: null, reason: '初派' });
  const before = JSON.stringify(st.chain);
  const out = reassignBatch(st, ['R1'], 'B', 't2', 'A换班');
  assert.equal(JSON.stringify(out.state.chain.slice(0, 1)), before);
  assert.equal(out.state.chain.length, 2);
  assert.equal(out.state.chain[1]?.to, 'B');
});
test('拒收与退回符合合法边，非法边被拒', () => {
  let st = emptyState();
  st = { ...st, status: { R1: 'assigned' } };
  const rejected = rejectRequest(st, 'R1', '重复', 't');
  assert.equal(rejected.state.status.R1, 'rejected');
  assert.equal(canTransition('closed', 'assigned'), false);
  assert.equal(canTransition('open', 'handed_over'), false);
  const returned = returnForRefill(st, 'R1', '要素不全', 't');
  assert.equal(returned.state.status.R1, 'open');
});

test('派单确认：未签认标待确认，签认后才 assigned', () => {
  const requests = [req('R1'), req('R2')];
  const assignments = [{ request_no: 'R1', assignee: 'S1', post: '主诊', cursor: 1 }];
  const plan = buildPlan(requests, assignments, emptyState());
  assert.equal(plan[0]?.confirmed, false);
  const out = applySignoffs(requests, plan, [{ request_no: 'R1', signer: '总值班', signed_at: 't', action: 'confirm' }], assignments);
  assert.equal(out.requests[0]?.status, 'assigned');
  assert.ok(out.requests[1]?.flags.includes('pending_confirm'));
  assert.equal(out.requests[1]?.status, 'open');
});
