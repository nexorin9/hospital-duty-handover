/**
 * 取数与归一层的竖切用例：真实形态样例（含脏行）→ 内部主结构 → 幂等键 → 依据绑定。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readCsvFile } from '../src/ingest/csv-file.ts';
import { normalizeRows, idempotencyKey } from '../src/ingest/normalize.ts';
import { ColumnMissingError, mapHeaders } from '../src/ingest/headers.ts';
import { decodeText, EncodingError } from '../src/ingest/encoding.ts';
import { parseShiftDir } from '../src/shifts.ts';
import { loadBasis } from '../src/rules/loader.ts';
import { classifyBaseline } from '../src/classify/baseline.ts';
import { bindBasis } from '../src/classify/basis.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SAMPLE = `${ROOT}inbox/2026-11-18-夜/requests.csv`;

function loadSample() {
  const parsed = readCsvFile(SAMPLE);
  const shift = parseShiftDir('2026-11-18-夜');
  const normalized = normalizeRows({
    header: parsed.header,
    rows: parsed.rows,
    lineNumbers: parsed.line_numbers,
    shift,
    sourceRefBase: 'inbox/2026-11-18-夜/requests.csv',
    ingestedVia: 'file',
  });
  return { parsed, normalized };
}

test('样例登记表：15 行 → 13 条有效 + 2 条脏行被计数跳过', () => {
  const { normalized } = loadSample();
  assert.equal(normalized.total_rows, 15);
  assert.equal(normalized.accepted, 13);
  assert.equal(normalized.skipped, 2);
  const codes = normalized.issues.map((i) => i.code).sort();
  assert.deepEqual(codes, ['ROW_FIELD_MISSING', 'TIME_REVERSED']);
});

test('GB18030 行被转码保留，不丢数据', () => {
  const { parsed, normalized } = loadSample();
  assert.deepEqual(parsed.recovered_lines, [16]);
  const gbkRow = normalized.requests.find((r) => r.source_ref.endsWith('#L16'));
  assert.ok(gbkRow, '第 16 行（GB18030）应当被保留');
  assert.equal(gbkRow.requester_dept, '麻醉科');
  assert.ok(gbkRow.raw_text.includes('㑇'), '生僻字应当正确解码');
});

test('脏行给出可读原因，不静默丢弃', () => {
  const { normalized } = loadSample();
  const missing = normalized.issues.find((i) => i.code === 'ROW_FIELD_MISSING');
  assert.ok(missing);
  assert.equal(missing.line_no, 14);
  assert.match(missing.detail, /缺 1 列/);
  const reversed = normalized.issues.find((i) => i.code === 'TIME_REVERSED');
  assert.ok(reversed);
  assert.equal(reversed.line_no, 15);
  assert.match(reversed.detail, /登记时间倒挂/);
});

test('幂等键三段式可复算', () => {
  const { normalized } = loadSample();
  for (const req of normalized.requests) {
    const expected = createHash('sha256')
      .update(`${req.request_no}|${req.channel}|${req.raised_at}`)
      .digest('hex');
    assert.equal(req.idempotency_key, expected);
    assert.equal(req.idempotency_key, idempotencyKey(req.request_no, req.channel, req.raised_at));
  }
});

test('幂等键对同一请求稳定：重复归一结果一致', () => {
  const first = loadSample().normalized.requests.map((r) => r.idempotency_key);
  const second = loadSample().normalized.requests.map((r) => r.idempotency_key);
  assert.deepEqual(first, second);
});

test('表头缺列时报 COLUMN_MISSING 并列出实际表头', () => {
  assert.throws(
    () => mapHeaders(['登记时间', '来源']),
    (err: unknown) => {
      assert.ok(err instanceof ColumnMissingError);
      assert.equal(err.code, 'COLUMN_MISSING');
      assert.deepEqual(err.actual_headers, ['登记时间', '来源']);
      assert.match(err.message, /事项/);
      return true;
    },
  );
});

test('表头别名可对齐同义列名', () => {
  const { index } = mapHeaders(['提出时间', '渠道', '请求科室', '事由', '登记内容']);
  assert.equal(index.raised_at, 0);
  assert.equal(index.channel, 1);
  assert.equal(index.requester_dept, 2);
  assert.equal(index.title, 3);
  assert.equal(index.raw_text, 4);
});

test('纯 UTF-8 文件按 UTF-8 解码', () => {
  const decoded = decodeText(Buffer.from('登记时间,来源\n2026-11-18 20:00,电话\n', 'utf8'));
  assert.equal(decoded.encoding, 'utf-8');
  assert.deepEqual(decoded.recovered_lines, []);
});

test('两种编码都不认的行报 ENC_UNKNOWN 并给候选编码', () => {
  assert.throws(
    () => decodeText(Buffer.from([0xff, 0xfe, 0xfd, 0xfc, 0x0a])),
    (err: unknown) => {
      assert.ok(err instanceof EncodingError);
      assert.equal(err.code, 'ENC_UNKNOWN');
      assert.match(err.message, /候选编码/);
      return true;
    },
  );
});

test('登记时刻落在班次窗口外时报 TIME_OUT_OF_WINDOW', () => {
  const parsed = readCsvFile(SAMPLE);
  const shift = parseShiftDir('2026-11-18-夜');
  const normalized = normalizeRows({
    header: parsed.header,
    rows: [['2026-11-18 07:12', '电话', '骨科', '会诊', '骨科夜间会诊申请，请医师到场评估']],
    lineNumbers: [2],
    shift,
    sourceRefBase: 'inbox/2026-11-18-夜/requests.csv',
  });
  assert.equal(normalized.accepted, 0);
  assert.equal(normalized.issues[0]?.code, 'TIME_OUT_OF_WINDOW');
});

test('依据绑定：会诊挂 R-P1-09，急危重挂 R-P1-10，条款与原句来自依据表', () => {
  const basis = loadBasis(`${ROOT}rules/basis.yaml`);
  const consult = bindBasis(basis, '会诊', '急');
  assert.equal(consult.basis_refs.length, 1);
  assert.equal(consult.basis_refs[0]?.rule_id, 'R-P1-09');
  assert.equal(consult.basis_refs[0]?.clause, '三(2)-2');
  assert.match(consult.basis_refs[0]?.quote ?? '', /急会诊应当在会诊请求发出后10分钟内到位/);
  assert.equal(consult.sla_minutes, 10);

  const critical = bindBasis(basis, '抢救', '急危重');
  assert.equal(critical.basis_refs.length, 1);
  assert.equal(critical.basis_refs[0]?.rule_id, 'R-P1-10');
  assert.equal(critical.basis_refs[0]?.clause, '七(2)-2');
  assert.match(critical.basis_refs[0]?.quote ?? '', /建立绿色通道机制/);
});

test('规则基线：否定结构与科室简称归一', () => {
  const negated = classifyBaseline('普外科术后患者夜间需要上级医师到场查看，主任在台下手术', '普外科');
  assert.equal(negated.category, '会诊');
  assert.equal(negated.dept_hint, '普外科');

  const abbrev = classifyBaseline('心内科夜间会诊申请，请尽快到场评估', null);
  assert.equal(abbrev.dept_hint, '心内科');
  assert.equal(abbrev.urgency, '急');
});

test('task5: 归一结果逐条通过 zod schema（三形态共用契约）', () => {
  const { normalized } = loadSample();
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return import('../src/ingest/types.ts').then(({ validateDutyRequest }) => {
    for (const req of normalized.requests) {
      const check = validateDutyRequest(req);
      assert.ok(check.ok, `归一结果应通过 schema：${check.ok ? '' : check.errors.join('; ')}`);
    }
  });
});
