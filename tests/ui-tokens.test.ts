/**
 * 令牌层验收：终端 ANSI 色值必须由 tokens.json 构造，
 * 报告页样式必须只引用变量，图标表不得混入 emoji。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { DESIGN_DIR, REPORT_CSS, TOKENS_CSS, TOKENS_JSON } from '../src/ui/paths.ts';
import {
  BOLD,
  ICONS,
  RESET,
  bg,
  fg,
  paint,
  stripAnsi,
  type TerminalRole,
} from '../src/ui/tokens.ts';

const tokens = JSON.parse(readFileSync(TOKENS_JSON, 'utf8')) as {
  color: Record<string, Record<string, string>>;
};

test('终端 ANSI 色值由 tokens.json 深色档构造（终端与报告页同源）', () => {
  const danger = tokens.color.dark!['danger']!;
  const packed = Number.parseInt(danger.slice(1), 16);
  const r = (packed >> 16) & 0xff;
  const g = (packed >> 8) & 0xff;
  const b = packed & 0xff;

  assert.equal(fg('danger'), `\u001b[38;2;${r};${g};${b}m`);
  assert.equal(bg('danger'), `\u001b[48;2;${r};${g};${b}m`);
});

test('paint 包裹语义位后可用 stripAnsi 还原原文', () => {
  const text = '未闭环且已超时限';
  const painted = paint('danger', text, { bold: true });
  assert.ok(painted.includes(text));
  assert.ok(painted.startsWith(BOLD));
  assert.ok(painted.endsWith(RESET));
  assert.equal(stripAnsi(painted), text);
});

test('令牌文件两档语义位齐全（缺一个即抛错）', () => {
  const roles: TerminalRole[] = ['text', 'text-muted', 'accent', 'danger', 'warning', 'success', 'info'];
  for (const role of roles) {
    assert.ok(tokens.color.dark![role], `深色档缺少 ${role}`);
    assert.ok(tokens.color.light![role], `浅色档缺少 ${role}`);
  }
});

test('report.css 只引用 tokens 变量，不含裸色值', () => {
  const css = readFileSync(REPORT_CSS, 'utf8');
  const hexHits = css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
  assert.deepEqual(hexHits, [], `report.css 出现裸色值：${hexHits.join(', ')}`);
});

test('tokens.css 定义两档且深色档走独立令牌', () => {
  const css = readFileSync(TOKENS_CSS, 'utf8');
  assert.match(css, /:root\s*\{/);
  assert.match(css, /\[data-theme="dark"\]\s*\{/);
});

test('图标登记表用 Lucide 名称与文字标签，不含 emoji', () => {
  const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{2B00}-\u{2BFF}]/u;
  for (const [name, spec] of Object.entries(ICONS)) {
    assert.ok(spec.lucide.length > 0, `${name} 缺 Lucide 图标名`);
    assert.ok(spec.label.length > 0, `${name} 缺文字标签`);
    assert.ok(!emoji.test(spec.label), `${name} 的标签含 emoji`);
    assert.ok([14, 16, 20].includes(spec.size), `${name} 的图标尺寸不在 14/16/20 内`);
  }
});

test('设计资产可从包内路径定位（不依赖调用方工作目录）', () => {
  assert.ok(TOKENS_CSS.endsWith(join('design-system', 'default', 'tokens.css')));
  assert.ok(REPORT_CSS.endsWith(join('design-system', 'default', 'report.css')));
  assert.ok(TOKENS_JSON.startsWith(DESIGN_DIR));
});
