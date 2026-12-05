/**
 * 时间工具：全部按东八区（+08:00）处理，与运行机器的本地时区无关。
 * 院内值班登记、班次窗口、SLA 时限都以院区本地时间为准。
 */

export const TZ_OFFSET_MINUTES = 8 * 60;

const DATE_TIME_RE =
  /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2})[:：](\d{1,2})(?:[:：](\d{1,2}))?$/;

const DATE_RE = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/;

/** 把「年-月-日 时:分[:秒]」解析成绝对时刻；解析不出来返回 null（不猜）。 */
export function parseLocal(text: string): Date | null {
  const trimmed = text.trim();
  const m = DATE_TIME_RE.exec(trimmed);
  if (m) {
    const [, y, mo, d, hh, mm, ss] = m;
    return new Date(
      Date.UTC(
        Number(y),
        Number(mo) - 1,
        Number(d),
        Number(hh),
        Number(mm),
        Number(ss ?? '0'),
      ) -
        TZ_OFFSET_MINUTES * 60_000,
    );
  }
  const dm = DATE_RE.exec(trimmed);
  if (dm) {
    const [, y, mo, d] = dm;
    return new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)) - TZ_OFFSET_MINUTES * 60_000);
  }
  return null;
}

/** 绝对时刻 → 东八区 ISO 串（形如 2026-11-18T21:05:00+08:00）。 */
export function toLocalIso(date: Date): string {
  const shifted = new Date(date.getTime() + TZ_OFFSET_MINUTES * 60_000);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return (
    `${shifted.getUTCFullYear()}-${p(shifted.getUTCMonth() + 1)}-${p(shifted.getUTCDate())}` +
    `T${p(shifted.getUTCHours())}:${p(shifted.getUTCMinutes())}:${p(shifted.getUTCSeconds())}+08:00`
  );
}

/** 东八区本地日历日（形如 2026-11-18）。 */
export function localDate(date: Date): string {
  const shifted = new Date(date.getTime() + TZ_OFFSET_MINUTES * 60_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${shifted.getUTCFullYear()}-${p(shifted.getUTCMonth() + 1)}-${p(shifted.getUTCDate())}`;
}

/** 已耗时的人话表述：1 小时 12 分 / 8 分。 */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  const totalMinutes = Math.floor(ms / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes} 分`;
  if (minutes === 0) return `${hours} 小时`;
  return `${hours} 小时 ${minutes} 分`;
}

/**
 * 从自由文本里抽出一个「当日 HH:mm」时刻（用于时间倒挂检测）。
 * 只认 0–23 点、0–59 分，抽不到返回 null。
 */
export function extractClockTime(text: string): { hour: number; minute: number } | null {
  const m = /(?:^|[^\d])([01]?\d|2[0-3])[:：](\d{2})(?![\d])/.exec(text);
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (minute > 59) return null;
  return { hour, minute };
}
