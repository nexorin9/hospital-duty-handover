/**
 * HIS 出站写与恢复（task 11/29/33/31）
 * 重点：默认 dry-run 出站为 0；真实协议 + 凭据位 + body 字段规范；替身只在 tests/。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DutyRequest } from '../src/ingest/types.ts';
import {
  buildWritebackBody, buildWritePlan, writePlanFile, executePlan, postOne,
  type WriteFetcher, type HttpResponse,
} from '../src/writeback/client.ts';
import { writeWithRecovery, writeFailedList } from '../src/writeback/recover.ts';
import { replayFailed, verifyReceipt } from '../src/writeback/replay.ts';

function req(over: Partial<DutyRequest> = {}): DutyRequest {
  return {
    request_no: 'DR-001', channel: 'phone', raised_at: '2026-11-18T21:00:00+08:00', raw_text: '心内科会诊',
    requester_dept: '心内科', category: '会诊', urgency: '急', dept_hint: '心内科',
    basis_refs: [{ rule_id: 'R-P1-09', clause: '三(2)-2', quote: '10分钟内到位' }], status: 'assigned',
    assignee: 'S1', handover_from: null, handover_to: null,
    source_ref: 't', ingested_via: 'file', flags: [], idempotency_key: 'abc123', ...over,
  };
}

function okResp(status: number, data: Record<string, unknown>): HttpResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => ({ data }), text: async () => JSON.stringify(data) };
}

test('body 字段规范：与 spec.md §6 逐项一致', () => {
  const body = buildWritebackBody(req());
  assert.deepEqual(Object.keys(body).sort(), [
    'assignee', 'basis_refs', 'category', 'duty_group', 'handover_from', 'handover_to',
    'raised_at', 'request_no', 'requester_dept', 'status', 'text', 'urgency',
  ]);
  assert.equal(body.request_no, 'DR-001');
  assert.deepEqual(body.basis_refs[0]?.rule_id, 'R-P1-09');
});

test('回写计划：两个端点；默认 dry-run 出站请求计数为 0', async () => {
  const items = buildWritePlan([req({ status: 'handed_over', handover_from: 'A', handover_to: 'B' })]);
  assert.equal(items.length, 2);
  assert.deepEqual(items.map((i) => i.endpoint), ['duty-requests', 'duty-handovers']);
  let outbound = 0;
  const fetcher: WriteFetcher = async () => { outbound += 1; return okResp(200, {}); };
  const dir = mkdtempSync(join(tmpdir(), 'wb-'));
  const planPath = join(dir, 'writeback-plan.json');
  writePlanFile(planPath, items);
  assert.ok(existsSync(planPath));
  const plan = JSON.parse(readFileSync(planPath, 'utf8'));
  assert.equal(plan.dry_run, true);
  // dry-run：executePlan confirm=false 不发请求（postOne 会抛，executePlan 不调）
  const result = await writeWithRecovery(items, { hisBaseUrl: 'http://his', hisApiToken: 't', confirm: false, fetcher });
  assert.equal(result.outboundCount, 0);
  assert.equal(outbound, 0);
});

test('真实协议头：Bearer + Idempotency-Key，两个端点路径正确', async () => {
  const seen: { url: string; auth: string; key: string; body: unknown }[] = [];
  const fetcher: WriteFetcher = async (url, init) => {
    seen.push({
      url,
      auth: (init.headers as Record<string, string>).Authorization!,
      key: (init.headers as Record<string, string>)['Idempotency-Key']!,
      body: JSON.parse(String(init.body)),
    });
    return okResp(200, { request_no: 'DR-001', status: 'assigned', signed_at: null });
  };
  const items = buildWritePlan([req()]);
  await executePlan(items, { hisBaseUrl: 'http://his.example', hisApiToken: 'TOKEN-X', confirm: true, fetcher });
  assert.equal(seen.length, 1);
  assert.match(seen[0]!.url, /\/api\/v1\/duty-requests$/);
  assert.equal(seen[0]!.auth, 'Bearer TOKEN-X');
  assert.equal(seen[0]!.key, 'abc123');
});

test('幂等重投：同幂等键重投，服务端记录不增加（替身模拟服务端去重）', async () => {
  const server = new Map<string, number>();
  const fetcher: WriteFetcher = async (_url, init) => {
    const key = (init.headers as Record<string, string>)['Idempotency-Key']!;
    server.set(key, (server.get(key) ?? 0) + 1);
    return okResp(200, { request_no: 'DR-001', status: 'assigned', signed_at: null });
  };
  const item = buildWritePlan([req()])[0]!;
  const opts = { hisBaseUrl: 'http://his', hisApiToken: 't', confirm: true, fetcher };
  await postOne(item, opts);
  await postOne(item, opts); // 重复投递
  assert.equal(server.size, 1, '服务端按幂等键只有一条记录');
});

test('超时再探：同一幂等键再发一次，成功则不进失败清单', async () => {
  let calls = 0;
  const keys: string[] = [];
  const fetcher: WriteFetcher = async (_url, init) => {
    calls += 1;
    keys.push((init.headers as Record<string, string>)['Idempotency-Key']!);
    if (calls === 1) throw new DOMException('timeout', 'TimeoutError');
    return okResp(200, { request_no: 'DR-001', status: 'assigned', signed_at: null });
  };
  const item = buildWritePlan([req()])[0]!;
  const r = await writeWithRecovery([item], {
    hisBaseUrl: 'http://his', hisApiToken: 't', confirm: true, fetcher, backoffBaseMs: 1,
  });
  assert.equal(r.failed.length, 0);
  assert.equal(calls, 2);
  assert.deepEqual(keys, ['abc123', 'abc123'], '两次用同一幂等键');
});

test('5xx 退避耗尽 → writeback_failed 清单条数与失败数一致', async () => {
  let calls = 0;
  const fetcher: WriteFetcher = async () => { calls += 1; return okResp(503, { error: 'busy' }); };
  const item = buildWritePlan([req()])[0]!;
  const r = await writeWithRecovery([item], {
    hisBaseUrl: 'http://his', hisApiToken: 't', confirm: true, fetcher, maxRetries: 2, backoffBaseMs: 1,
  });
  assert.equal(r.failed.length, 1);
  assert.equal(r.failed[0]?.error_code, 'HTTP_5XX');
  assert.ok(r.failed[0]!.retries <= 2);
  assert.equal(calls, 3, '首次 + 2 次退避');
  const dir = mkdtempSync(join(tmpdir(), 'fail-'));
  const p = join(dir, 'writeback_failed.json');
  writeFailedList(p, r.failed);
  assert.equal(JSON.parse(readFileSync(p, 'utf8')).count, 1);
});

test('回执核对：请求号/状态/签认时间三字段，不符进 writeback_failed', () => {
  const item = buildWritePlan([req({ status: 'handed_over', handover_from: 'A', handover_to: 'B' })])[1]!;
  const good = verifyReceipt(item, {
    request_no: 'DR-001', endpoint: 'duty-handovers', http_status: 200,
    ack: { request_no: 'DR-001', status: 'handed_over', signed_at: '2026-11-19T08:00:00+08:00' },
    ok: true, error_code: null, digest: '',
  });
  assert.equal(good.matched, true);
  const bad = verifyReceipt(item, {
    request_no: 'DR-001', endpoint: 'duty-handovers', http_status: 200,
    ack: { request_no: 'DR-999', status: 'open', signed_at: null },
    ok: true, error_code: null, digest: '',
  });
  assert.equal(bad.matched, false);
  assert.equal(bad.differences.length, 3);
});

test('重放：部分成功后重放不重复，终态齐全', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'replay-'));
  const p = join(dir, 'writeback_failed.json');
  writeFileSync(p, JSON.stringify({ items: [{
    request_no: 'DR-001', endpoint: 'duty-requests', error_code: 'HTTP_5XX', retries: 2,
    last_digest: 'busy', idempotency_key: 'abc123',
  }] }), 'utf8');
  const plan = buildWritePlan([req()]);
  const fetcher: WriteFetcher = async () => okResp(200, { request_no: 'DR-001', status: 'assigned', signed_at: null });
  const out = await replayFailed(p, plan, { hisBaseUrl: 'http://his', hisApiToken: 't', confirm: true, fetcher });
  assert.equal(out.states[0]?.terminal, '已写');
  assert.equal(out.expectedServerRecords, plan.length);
});

test('静态检查：源码与 .env.example 无硬编码密钥值', () => {
  const src = readFileSync(join(process.cwd(), 'src/writeback/client.ts'), 'utf8');
  const env = readFileSync(join(process.cwd(), '.env.example'), 'utf8');
  assert.ok(!/Bearer\s+[A-Za-z0-9]{16,}/.test(src), '源码无硬编码 Bearer token');
  assert.ok(env.includes('HIS_API_TOKEN=') && env.includes('MODEL_API_KEY='));
});
