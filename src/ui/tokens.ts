/**
 * 终端语义位常量 —— 终端侧的颜色与图标真源。
 *
 * 设计原则：**代码里不写色值**。颜色一律从 design-system/default/tokens.json
 * 读取（浅色档给报告页，深色档给终端），构造 24 位 ANSI 转义序列，
 * 因此终端与报告页的语义色天然对齐，改一处即改两处。
 *
 * 终端侧不用图标字符，只用文字标签 + 语义色（图标留给报告页的 Lucide 名称表）。
 */

import { readFileSync } from 'node:fs';
import { TOKENS_JSON } from './paths.ts';

/** 终端会话用深色档（与报告页浅色档语义一一对应）。 */
export const TERMINAL_TIER = 'dark' as const;

/** 终端可用的语义位。 */
export type TerminalRole =
  | 'surface'
  | 'surface-raised'
  | 'surface-header'
  | 'border'
  | 'text'
  | 'text-muted'
  | 'text-placeholder'
  | 'accent'
  | 'accent-hover'
  | 'accent-soft'
  | 'danger'
  | 'danger-soft'
  | 'warning'
  | 'warning-soft'
  | 'success'
  | 'success-soft'
  | 'info'
  | 'info-soft'
  | 'focus-ring';

/** 令牌文件里必须存在的语义位，缺一个就是令牌文件被改坏了。 */
const REQUIRED_ROLES: TerminalRole[] = [
  'surface',
  'surface-raised',
  'surface-header',
  'border',
  'text',
  'text-muted',
  'text-placeholder',
  'accent',
  'accent-hover',
  'accent-soft',
  'danger',
  'danger-soft',
  'warning',
  'warning-soft',
  'success',
  'success-soft',
  'info',
  'info-soft',
  'focus-ring',
];

interface TokenFile {
  color?: Record<string, Record<string, string>>;
}

let paletteCache: Map<TerminalRole, [number, number, number]> | null = null;

/** 从令牌文件读取深色档色值，转成 RGB 三元组。 */
function loadPalette(): Map<TerminalRole, [number, number, number]> {
  if (paletteCache) return paletteCache;

  let parsed: TokenFile;
  try {
    parsed = JSON.parse(readFileSync(TOKENS_JSON, 'utf8')) as TokenFile;
  } catch (err) {
    throw new Error(
      `读不到设计令牌文件（${TOKENS_JSON}）：${(err as Error).message}。` +
        '令牌是终端与报告页的共同真源，缺失则不得静默降级成默认色。',
    );
  }

  const tier = parsed.color?.[TERMINAL_TIER];
  if (!tier) {
    throw new Error(`令牌文件缺少 ${TERMINAL_TIER} 档（终端会话用深色档）`);
  }

  const palette = new Map<TerminalRole, [number, number, number]>();
  for (const role of REQUIRED_ROLES) {
    const value = tier[role];
    if (!value) {
      throw new Error(`令牌文件缺少语义位 ${TERMINAL_TIER}.${role}`);
    }
    palette.set(role, toRgb(value));
  }
  paletteCache = palette;
  return palette;
}

/** 把令牌色值转成 RGB 三元组（令牌文件统一写 6 位十六进制）。 */
function toRgb(value: string): [number, number, number] {
  const raw = value.trim();
  if (raw.length !== 7 || raw.charAt(0) !== '#') {
    throw new Error(`令牌色值格式不对（应为 6 位十六进制）：${value}`);
  }
  const packed = Number.parseInt(raw.slice(1), 16);
  if (Number.isNaN(packed)) {
    throw new Error(`令牌色值解析失败：${value}`);
  }
  return [(packed >> 16) & 0xff, (packed >> 8) & 0xff, packed & 0xff];
}

/** ANSI 控制序列。 */
export const ESC = '\u001b';
export const RESET = `${ESC}[0m`;
export const BOLD = `${ESC}[1m`;
export const DIM = `${ESC}[2m`;

/** 前景色转义序列。 */
export function fg(role: TerminalRole): string {
  const [r, g, b] = loadPalette().get(role)!;
  return `${ESC}[38;2;${r};${g};${b}m`;
}

/** 背景色转义序列。 */
export function bg(role: TerminalRole): string {
  const [r, g, b] = loadPalette().get(role)!;
  return `${ESC}[48;2;${r};${g};${b}m`;
}

/** 给一段文字套上语义位。 */
export function paint(role: TerminalRole, text: string, options: { bold?: boolean } = {}): string {
  const prefix = `${options.bold ? BOLD : ''}${fg(role)}`;
  return `${prefix}${text}${RESET}`;
}

/** 去掉全部 ANSI 序列（导出纯文本、重定向到文件时用）。 */
export function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;]*m/g, '');
}

/**
 * 图标登记表：报告页用 Lucide 线性图标（随包内嵌 SVG，不联网），
 * 终端用文字标签。二者一一对应，颜色之外的第二重语义（WCAG 1.4.1）。
 */
export interface IconSpec {
  /** Lucide 图标名（大小写与 Lucide 官方一致） */
  lucide: string;
  /** 终端用的文字标签 */
  label: string;
  /** 图标尺寸（跟字号走：14/16/20） */
  size: 14 | 16 | 20;
}

export const ICONS = {
  assigned: { lucide: 'circle-check', label: '已派单', size: 16 },
  pendingHuman: { lucide: 'circle-alert', label: '待人工', size: 16 },
  overdue: { lucide: 'triangle-alert', label: '已超时限', size: 16 },
  handedOver: { lucide: 'arrow-left-right', label: '已移交', size: 16 },
  basis: { lucide: 'scroll-text', label: '依据出处', size: 14 },
  ledger: { lucide: 'table-2', label: '移交清单', size: 16 },
  print: { lucide: 'printer', label: '打印', size: 16 },
} as const satisfies Record<string, IconSpec>;

export type IconName = keyof typeof ICONS;
