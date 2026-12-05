/**
 * 取数形态②③失败路径（task 17 / 18）
 * DB 四类：UNREACHABLE / PERMISSION / COLUMN_MISSING / ENCODING；
 * OA 四类：TIMEOUT / 4XX / 5XX（退避耗尽）/ 部分成功。
 * 替身（QueryRunner / Fetcher）只在 tests/ 里。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadRosterFromView, DbViewError, type QueryRunner } from '../src/ingest/db-view.ts';
import { readDutyRequests, HttpApiError, bodyDigest, type Fetcher, type FetchResponse } from '../src/ingest/http-api.ts';

const OK_ROW = {
  dept_code: '心内科', post: '总值班', staff_id: 'S001', shift_code: '夜',
  start_at: '2026-11-18T20:00:00+08:00', end_at: '2026-11-19T08:00:00+08:00',
  practicing_org: '本院', off_duty: false, capacity: 2, contact: '13800000000',
};

function dbFail(code: string, msg: string): QueryRunner {
  return async () => { throw Object.assign(new Error(msg), { code }); };
}

test('db-view: UNREACHABLE', async () => {
  await assert.rejects(
    loadRosterFromView({ dsn: 'x', shiftCode: '夜', runner: dbFail('ECONNREFUSED', 'connect ECONNREFUSED') }),
    (e: unknown) => e instanceof DbViewError && e.code === 'DB_UNREACHABLE',
  );
});
test('db-view: PERMISSION_DENIED', async () => {
  await assert.rejects(
    loadRosterFromView({ dsn: 'x', shiftCode: '夜', runner: dbFail('42501', 'permission denied for view') }),
    (e: unknown) => e instanceof DbViewError && e.code === 'DB_PERMISSION_DENIED',
  );
});
test('db-view: COLUMN_MISSING（视图改名缺列）', async () => {
  const renamed = { ...OK_ROW } as Record<string, unknown>;
  delete renamed.contact;
  delete renamed.capacity;
  const runner: QueryRunner = async () => ({ rows: [renamed] });
  await assert.rejects(
    loadRosterFromView({ dsn: 'x', shiftCode: '夜', runner }),
    (e: unknown) => e instanceof DbViewError && e.code === 'DB_COLUMN_MISSING',
  );
});
test('db-view: ENCODING', async () => {
  await assert.rejects(
    loadRosterFromView({ dsn: 'x', shiftCode: '夜', runner: dbFail('22P05', 'untranslatable character') }),
    (e: unknown) => e instanceof DbViewError && e.code === 'DB_ENCODING',
  );
});
test('db-view: 正常装载 + DB 失败不阻断别的形态（此处等价于返回空/抛错可区分）', async () => {
  const runner: QueryRunner = async () => ({ rows: [OK_ROW] });
  const slots = await loadRosterFromView({ dsn: 'x', shiftCode: '夜', runner });
  assert.equal(slots.length, 1);
  assert.equal(slots[0]?.off_duty, false);
});

function httpFetch(status: number, body: unknown): Fetcher {
  return async () => ({ ok: status >= 200 && status < 300, status, json: async () => body } as FetchResponse);
}

test('http-api: 404 透传错误码与错误体摘要（不含凭据）', async () => {
  await assert.rejects(
    readDutyRequests({
      baseUrl: 'http://oa.test', apiToken: 'SECRET', shiftCode: '夜',
      fetcher: httpFetch(404, { error: 'not found', token: 'SECRET123' }),
    }),
    (e: unknown) => {
      assert.ok(e instanceof HttpApiError);
      assert.equal(e.code, 'HTTP_4XX');
      assert.equal(e.status, 404);
      assert.ok(!e.bodyDigest.includes('SECRET123'), '摘要不得含凭据');
      return true;
    },
  );
});

test('http-api: 500 退避 2 次后仍失败 → HTTP_5XX', async () => {
  let calls = 0;
  const fetcher: Fetcher = async () => {
    calls += 1;
    return { ok: false, status: 500, json: async () => ({ error: 'server' }) } as FetchResponse;
  };
  await assert.rejects(
    readDutyRequests({ baseUrl: 'http://oa.test', apiToken: 't', shiftCode: '夜', fetcher, maxRetries: 2 }),
    (e: unknown) => e instanceof HttpApiError && e.code === 'HTTP_5XX' && e.status === 500,
  );
  assert.equal(calls, 3, '首次 + 2 次退避 = 3 次请求');
});

test('http-api: 500 退避后成功（第 2 次返回 200）', async () => {
  let calls = 0;
  const fetcher: Fetcher = async () => {
    calls += 1;
    if (calls < 2) return { ok: false, status: 503, json: async () => ({}) } as FetchResponse;
    return { ok: true, status: 200, json: async () => ({ data: [] }) } as FetchResponse;
  };
  const res = await readDutyRequests({ baseUrl: 'http://oa.test', apiToken: 't', shiftCode: '夜', fetcher, maxRetries: 2 });
  assert.equal(res.counts.total, 0);
  assert.equal(calls, 2);
});

test('http-api: 部分成功（3 条中 1 条缺字段）', async () => {
  const data = [
    { request_no: 'R1', channel: 'phone', raised_at: '2026-11-18T21:00:00+08:00', raw_text: '会诊' },
    { request_no: '', channel: 'phone', raised_at: '2026-11-18T21:10:00+08:00', raw_text: 'x' },
    { request_no: 'R3', channel: 'paper', raised_at: '2026-11-18T21:20:00+08:00', raw_text: '抢救' },
  ];
  const res = await readDutyRequests({
    baseUrl: 'http://oa.test', apiToken: 't', shiftCode: '夜', fetcher: httpFetch(200, { data }),
  });
  assert.equal(res.counts.total, 3);
  assert.equal(res.counts.accepted, 2);
  assert.equal(res.counts.invalid, 1);
  assert.equal(res.issues[0]?.code, 'INVALID_ROW');
});

test('http-api: 超时 → HTTP_TIMEOUT', async () => {
  const fetcher: Fetcher = async () => { throw new DOMException('timeout', 'TimeoutError'); };
  await assert.rejects(
    readDutyRequests({ baseUrl: 'http://oa.test', apiToken: 't', shiftCode: '夜', fetcher }),
    (e: unknown) => e instanceof HttpApiError && e.code === 'HTTP_TIMEOUT',
  );
});

test('错误体摘要限长 200 且脱敏', () => {
  const long = 'token: ABCDEFGHIJ ' + 'x'.repeat(500);
  const digest = bodyDigest(long);
  assert.ok(digest.length <= 200);
  assert.ok(!digest.includes('ABCDEFGHIJ'));
});
