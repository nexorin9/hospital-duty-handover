/**
 * 班次窗口：值班登记目录名形如 inbox/2026-11-18-夜/，
 * 目录名同时给出「日期」与「班次」，交班清单按班次出。
 */

import { parseLocal } from './time.ts';

export interface ShiftWindow {
  /** 班次代号（目录名里的那一段） */
  code: string;
  /** 中文班次名 */
  label: string;
  /** 起始时刻 HH:mm */
  start: string;
  /** 结束时刻 HH:mm */
  end: string;
  /** 是否跨零点（夜班 20:00 → 次日 08:00） */
  crossesDay: boolean;
}

export const SHIFTS: Record<string, ShiftWindow> = {
  日: { code: '日', label: '日班', start: '08:00', end: '20:00', crossesDay: false },
  小夜: { code: '小夜', label: '小夜班', start: '16:00', end: '24:00', crossesDay: false },
  夜: { code: '夜', label: '夜班', start: '20:00', end: '08:00', crossesDay: true },
};

export interface ShiftRef {
  /** 目录名里的日期，形如 2026-11-18 */
  date: string;
  shift: ShiftWindow;
  /** 班次目录名，形如 2026-11-18-夜 */
  dirName: string;
}

export class ShiftParseError extends Error {
  readonly code = 'SHIFT_UNKNOWN';
  constructor(message: string) {
    super(message);
    this.name = 'ShiftParseError';
  }
}

/** 从目录名解析班次；目录名不认得就报错，不猜。 */
export function parseShiftDir(dirName: string): ShiftRef {
  const idx = dirName.lastIndexOf('-');
  if (idx <= 0) {
    throw new ShiftParseError(`班次目录名无法解析（期望 <日期>-<班次>）：${dirName}`);
  }
  const date = dirName.slice(0, idx);
  const code = dirName.slice(idx + 1);
  const shift = SHIFTS[code];
  if (!shift) {
    throw new ShiftParseError(
      `未知班次代号「${code}」，本轮支持：${Object.keys(SHIFTS).join(' / ')}`,
    );
  }
  if (!parseLocal(`${date} ${shift.start}`)) {
    throw new ShiftParseError(`班次目录名里的日期无法解析：${date}`);
  }
  return { date, shift, dirName };
}

export interface ShiftBounds {
  start: Date;
  end: Date;
}

/** 班次窗口的绝对起止时刻。 */
export function shiftBounds(ref: ShiftRef): ShiftBounds {
  const start = parseLocal(`${ref.date} ${ref.shift.start}`);
  const endDate = ref.shift.crossesDay ? nextDay(ref.date) : ref.date;
  const end = parseLocal(`${endDate} ${ref.shift.end}`);
  if (!start || !end) {
    throw new ShiftParseError(`班次窗口无法解析：${ref.dirName}`);
  }
  return { start, end };
}

function nextDay(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  if (!y || !m || !d) return date;
  const shifted = new Date(Date.UTC(y, m - 1, d + 1));
  const p = (n: number) => String(n).padStart(2, '0');
  return `${shifted.getUTCFullYear()}-${p(shifted.getUTCMonth() + 1)}-${p(shifted.getUTCDate())}`;
}
