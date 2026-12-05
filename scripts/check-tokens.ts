#!/usr/bin/env node
/**
 * 令牌一致性校验：design-system/default/tokens.json 是真源，
 * tokens.css 必须逐项与它一致。
 *
 * 为什么要有这个脚本：终端 ANSI 色值由 tokens.json 构造（见 src/ui/tokens.ts），
 * 报告页颜色来自 tokens.css。两处一旦漂移，终端与打印件就会颜色不一致，
 * 而这种不一致肉眼很难发现 —— 所以在构建时挡住。
 *
 *   node scripts/check-tokens.ts
 *
 * 退出码 0 = 一致；1 = 有差异（逐条打印差在哪）。
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DESIGN_DIR } from '../src/ui/paths.ts';

interface Tokens {
  color: Record<string, Record<string, string>>;
  shadow: Record<string, Record<string, string>>;
  font: Record<string, string>;
  'font-size': Record<string, string>;
  'line-height': Record<string, string>;
  'font-weight': Record<string, string>;
  space: Record<string, string>;
  radius: Record<string, string>;
  duration: Record<string, string>;
  easing: Record<string, string>;
  row: Record<string, string>;
  layout: Record<string, string>;
}

/** JSON 键名 → CSS 变量名；未列出的键按默认规则拼（见 buildExpectations）。 */
const CSS_NAME_OVERRIDES: Record<string, string> = {
  'row.default': '--row-h',
  'row.head': '--row-head',
  'row.compact': '--row-h-compact',
  'row.click': '--row-h-click',
  'layout.sidebar': '--sidebar-w',
  'layout.content-max': '--content-max',
  'font-size.2xs': '--text-2xs',
  'font-size.xs': '--text-xs',
  'font-size.sm': '--text-sm',
  'font-size.base': '--text-base',
  'font-size.lg': '--text-lg',
  'font-size.xl': '--text-xl',
  'font-size.2xl': '--text-2xl',
  'font-size.3xl': '--text-3xl',
  'line-height.tight': '--lh-tight',
  'line-height.body': '--lh-body',
  'line-height.table': '--lh-table',
  'line-height.number': '--lh-number',
  'font-weight.regular': '--weight-regular',
  'font-weight.medium': '--weight-medium',
  'font-weight.semibold': '--weight-semibold',
  'duration.1': '--dur-1',
  'duration.2': '--dur-2',
  'duration.3': '--dur-3',
  'duration.4': '--dur-4',
  'easing.enter': '--ease-enter',
  'easing.exit': '--ease-exit',
  'easing.move': '--ease-move',
};

const SCALAR_GROUPS: Array<{ group: keyof Omit<Tokens, 'color' | 'shadow'>; prefix: string }> = [
  { group: 'font', prefix: '--font-' },
  { group: 'font-size', prefix: '--text-' },
  { group: 'line-height', prefix: '--lh-' },
  { group: 'font-weight', prefix: '--weight-' },
  { group: 'space', prefix: '--space-' },
  { group: 'radius', prefix: '--radius-' },
  { group: 'duration', prefix: '--dur-' },
  { group: 'easing', prefix: '--ease-' },
  { group: 'row', prefix: '--row-' },
  { group: 'layout', prefix: '--' },
];

/** 取一档（如 light / dark）；缺档直接报错，不静默跳过。 */
function tierOf(group: Record<string, Record<string, string>>, name: string): Record<string, string> {
  const tier = group[name];
  if (!tier) {
    throw new Error(`令牌文件缺少 ${name} 档`);
  }
  return tier;
}

/** 归一化：折叠空白，便于多行值与单行值比较；逗号后空格不参与比较。 */
function normalize(value: string): string {
  return value.replace(/\s+/g, ' ').replace(/\s*,\s*/g, ',').trim();
}

/** 解析 CSS 块里的自定义属性声明。 */
function parseBlock(css: string, selector: RegExp): Map<string, string> {
  const match = css.match(selector);
  const vars = new Map<string, string>();
  if (!match) return vars;
  const body = match[1] ?? '';
  const declRe = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
  let decl: RegExpExecArray | null;
  while ((decl = declRe.exec(body)) !== null) {
    vars.set(decl[1]!, normalize(decl[2]!));
  }
  return vars;
}

function cssNameFor(group: string, key: string, prefix: string): string {
  const override = CSS_NAME_OVERRIDES[`${group}.${key}`];
  if (override) return override;
  return `${prefix}${key}`;
}

function main(): number {
  const tokensPath = join(DESIGN_DIR, 'tokens.json');
  const cssPath = join(DESIGN_DIR, 'tokens.css');

  const tokens = JSON.parse(readFileSync(tokensPath, 'utf8')) as Tokens;
  const css = readFileSync(cssPath, 'utf8');

  const lightBlock = parseBlock(css, /:root\s*\{([^}]*)\}/);
  const darkBlock = parseBlock(css, /\[data-theme=["']dark["']\]\s*\{([^}]*)\}/);

  const problems: string[] = [];

  // 浅色档：:root 里的全部内容（颜色 + 阴影 + 标量组）
  const expectedLight = new Map<string, string>();
  for (const [role, value] of Object.entries(tierOf(tokens.color, 'light'))) {
    expectedLight.set(`--color-${role}`, normalize(value));
  }
  for (const [role, value] of Object.entries(tierOf(tokens.shadow, 'light'))) {
    expectedLight.set(`--shadow-${role}`, normalize(value));
  }
  for (const { group, prefix } of SCALAR_GROUPS) {
    const values = tokens[group] as Record<string, string>;
    for (const [key, value] of Object.entries(values)) {
      expectedLight.set(cssNameFor(group, key, prefix), normalize(value));
    }
  }

  // 深色档：颜色 + 阴影（阴影在深色底上需要另算，故单独一档）
  const expectedDark = new Map<string, string>();
  for (const [role, value] of Object.entries(tierOf(tokens.color, 'dark'))) {
    expectedDark.set(`--color-${role}`, normalize(value));
  }
  for (const [role, value] of Object.entries(tierOf(tokens.shadow, 'dark'))) {
    expectedDark.set(`--shadow-${role}`, normalize(value));
  }

  for (const [scope, expected, actual] of [
    ['浅色档 :root', expectedLight, lightBlock],
    ['深色档 [data-theme="dark"]', expectedDark, darkBlock],
  ] as const) {
    for (const [name, value] of expected) {
      const got = actual.get(name);
      if (got === undefined) {
        problems.push(`${scope} 缺少变量 ${name}`);
      } else if (got !== value) {
        problems.push(`${scope} 变量 ${name} 不一致：CSS=${got} / JSON=${value}`);
      }
    }
    for (const name of actual.keys()) {
      if (!expected.has(name)) {
        problems.push(`${scope} 多出未登记变量 ${name}（请先写进 tokens.json）`);
      }
    }
  }

  if (problems.length > 0) {
    console.error(`令牌校验未通过，共 ${problems.length} 处差异：`);
    for (const p of problems) console.error(`  - ${p}`);
    return 1;
  }

  console.log(
    `令牌校验通过：浅色档 ${expectedLight.size} 个变量、深色档 ${expectedDark.size} 个变量与 tokens.json 逐项一致。`,
  );
  return 0;
}

process.exitCode = main();
