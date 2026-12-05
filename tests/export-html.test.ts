/**
 * 报告页骨架验收：四态可生成、表头与数据行齐备、样式只引用令牌变量。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { renderReportSkeleton } from '../src/export/html.ts';
import { REPORT_CSS } from '../src/ui/paths.ts';

test('data 态：表头、数据行与主角区齐备', () => {
  const html = renderReportSkeleton({ state: 'data', overdueCount: 3 });
  assert.match(html, /<table class="ledger">/);
  assert.match(html, /<th scope="col">请求号<\/th>/);
  assert.match(html, /<th scope="col">接班签字<\/th>/);
  assert.ok((html.match(/<tr>/g) ?? []).length >= 4, '数据行不足（含表头行）');
  assert.match(html, /class="lead__count">3</);
  assert.match(html, /state--loading" hidden/);
});

test('empty / error / loading 三态各自可见，其余隐藏', () => {
  const empty = renderReportSkeleton({ state: 'empty' });
  assert.match(empty, /state--empty"[^>]*>/);
  assert.match(empty, /state--error" hidden/);
  assert.match(empty, /state--loading" hidden/);
  assert.match(empty, /本班次没有登记到值班请求/);

  const error = renderReportSkeleton({ state: 'error' });
  assert.match(error, /state--error"[^>]*>/);
  assert.match(error, /DB_UNREACHABLE/);
  assert.match(error, /state--empty" hidden/);

  const loading = renderReportSkeleton({ state: 'loading' });
  assert.match(loading, /state--loading"[^>]*>/);
  assert.match(loading, /skeleton__row/);
  assert.match(loading, /state--empty" hidden/);
});

test('页面正文不含裸色值（令牌定义只在 style 块内）', () => {
  const html = renderReportSkeleton({ state: 'data' });
  const body = html.replace(/<style>[\s\S]*?<\/style>/, '');
  const hexHits = body.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
  assert.deepEqual(hexHits, [], `报告页正文出现裸色值：${hexHits.join(', ')}`);
});

test('样式表含焦点可见、降级与打印三块', () => {
  const css = readFileSync(REPORT_CSS, 'utf8');
  assert.match(css, /:focus-visible\s*\{/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(css, /@media print/);
});
