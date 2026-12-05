/**
 * 模型网关与判定内核（task 7 / 21）：五类错误码、审计 9 字段、降级不推进状态、
 * 越界条款拒绝、低置信拒答、多依据归并。网关替身只在 tests/。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelGateway } from '../src/model/gateway.ts';
import { AuditLog, AUDIT_FIELDS, toAuditLine } from '../src/model/audit.ts';
import { classifyRequest, bindVerifiedBasis, CONFIDENCE_THRESHOLD } from '../src/classify/engine.ts';
import { loadBasis } from '../src/rules/loader.ts';
import type { DutyRequest, BasisRef } from '../src/ingest/types.ts';
import type { ModelConfig } from '../src/config.ts';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const BASIS = loadBasis(join(ROOT, 'rules', 'basis.yaml'));
const CFG: ModelConfig = { baseUrl: 'http://model.test/v1', apiKey: 'k', model: 'qwen', timeoutMs: 5000 };

function makeReq(overrides: Partial<DutyRequest> = {}): DutyRequest {
  return {
    request_no: 'DR-T-001', channel: 'phone', raised_at: '2026-11-18T21:00:00+08:00',
    raw_text: '心内科急会诊申请，请尽快到场评估', requester_dept: '心内科',
    category: '会诊', urgency: '急', dept_hint: '心内科', basis_refs: [], status: 'open',
    assignee: null, handover_from: null, handover_to: null,
    source_ref: 'test#L2', ingested_via: 'file', flags: [],
    idempotency_key: 'a'.repeat(64), ...overrides,
  };
}

function okContent(verdict: Record<string, unknown>) {
  const content = JSON.stringify(verdict);
  return {
    ok: true, status: 200, text: async () => content,
    json: async () => ({
      choices: [{ message: { content } }],
      usage: { prompt_tokens: 10, completion_tokens: 20 },
    }),
  };
}

function gatewayWith(fetcher: ConstructorParameters<typeof ModelGateway>[0]['fetcher'], audit: AuditLog) {
  return new ModelGateway({ config: CFG, auditLog: audit, fetcher });
}

function freshAudit(): { audit: AuditLog; path: string } {
  const dir = mkdtempSync(join(tmpdir(), 'model-audit-'));
  const path = join(dir, 'model_calls.jsonl');
  return { audit: new AuditLog(path), path };
}

test('审计 9 字段固定，不含请求原文', () => {
  const line = JSON.parse(toAuditLine({
    request_id: 'R1', model: 'm', prompt_version: 'v1', latency_ms: 12,
    tokens_in: 1, tokens_out: 2, http_status: 200, error_code: null, degraded: false,
    // @ts-expect-error 故意塞入原文，验证被白名单剔除
    raw_text: '患者张三的诊断',
  }));
  assert.deepEqual(Object.keys(line).sort(), [...AUDIT_FIELDS].sort());
  assert.ok(!JSON.stringify(line).includes('张三'));
});

test('成功调用：结构化输出 + 审计 degraded=false', async () => {
  const { audit, path } = freshAudit();
  const verdict = {
    category: '会诊', urgency: '急', dept_hint: '心内科',
    basis_refs: [{ rule_id: 'R-P1-09', clause: '三(2)-2', quote: '按病情紧急程度' }],
    needs_human: false, confidence: 0.9, reason: '急会诊', negative_signals: [],
  };
  const gw = gatewayWith(async () => okContent(verdict), audit);
  const res = await gw.classify({
    requestId: 'R1', rawText: '急会诊', ruleCatalog: BASIS.rules,
    fallback: { category: '会诊', urgency: '急', deptHint: null, basisRefs: [] },
  });
  assert.equal(res.degraded, false);
  assert.equal(res.verdict.category, '会诊');
  const auditLine = JSON.parse(readFileSync(path, 'utf8').trim());
  assert.equal(auditLine.error_code, null);
  assert.equal(auditLine.degraded, false);
});

test('五类错误码：4XX / 5XX / TIMEOUT / UNREACHABLE / SCHEMA_INVALID 均降级不抛', async () => {
  const cases: { fetcher: ConstructorParameters<typeof ModelGateway>[0]['fetcher']; code: string }[] = [
    { fetcher: async () => ({ ok: false, status: 401, json: async () => ({}), text: async () => '' }), code: 'HTTP_4XX' },
    { fetcher: async () => ({ ok: false, status: 500, json: async () => ({}), text: async () => '' }), code: 'HTTP_5XX' },
    { fetcher: async () => { throw new DOMException('timeout', 'TimeoutError'); }, code: 'HTTP_TIMEOUT' },
    { fetcher: async () => { throw new Error('fetch failed'); }, code: 'MODEL_UNREACHABLE' },
    { fetcher: async () => okContent({ category: '未知' }), code: 'SCHEMA_INVALID' },
  ];
  for (const c of cases) {
    const { audit } = freshAudit();
    const gw = gatewayWith(c.fetcher, audit);
    const res = await gw.classify({
      requestId: 'R', rawText: '急会诊', ruleCatalog: BASIS.rules,
      fallback: { category: '会诊', urgency: '急', deptHint: null, basisRefs: [] },
    });
    assert.equal(res.degraded, true, `${c.code} 应降级`);
    assert.equal(res.errorCode, c.code);
    assert.equal(res.verdict.needs_human, true, '降级必须 needs_human');
  }
});

test('越界条款拒绝：表外 rule_id 被丢弃并记录 violation', () => {
  const refs: BasisRef[] = [
    { rule_id: 'R-P1-99', clause: '虚构', quote: '虚构条款' },
    { rule_id: 'R-P1-09', clause: '三(2)-2', quote: '按病情紧急程度' },
  ];
  const out = bindVerifiedBasis(BASIS, refs, '会诊', '急', 'R1');
  assert.equal(out.basisRefs.some((r) => r.rule_id === 'R-P1-99'), false);
  assert.ok(out.violations.some((v) => v.rule_id === 'R-P1-99'));
  assert.ok(out.basisRefs.some((r) => r.rule_id === 'R-P1-09'));
  // 条款文本由依据表覆盖，不采用模型给的 quote
  const r9 = out.basisRefs.find((r) => r.rule_id === 'R-P1-09')!;
  assert.match(r9.quote, /10分钟内到位/);
});

test('低置信拒答：confidence < 阈值 → needs_human', async () => {
  const { audit } = freshAudit();
  const verdict = {
    category: '会诊', urgency: '普通', dept_hint: '心内科', basis_refs: [],
    needs_human: false, confidence: CONFIDENCE_THRESHOLD - 0.1, reason: '', negative_signals: [],
  };
  const gw = gatewayWith(async () => okContent(verdict), audit);
  const out = await classifyRequest({ gateway: gw, basis: BASIS, request: makeReq() });
  assert.ok(out.request.flags.includes('needs_human'));
});

test('无网关时：状态停 open、degraded、不自动派单', async () => {
  const out = await classifyRequest({ gateway: null, basis: BASIS, request: makeReq() });
  assert.equal(out.degraded, true);
  assert.equal(out.request.status, 'open');
  assert.ok(out.request.flags.includes('needs_human'));
});
