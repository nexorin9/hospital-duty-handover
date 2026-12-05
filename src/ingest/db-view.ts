/**
 * 取数形态②：只读数据库视图 duty_roster_view。
 *
 * 真实路径用 pg 客户端连 $HIS_PG_DSN（只读账号）；测试通过注入 query 函数做替身，
 * 替身只在 tests/ 出现。四类失败路径各有独立错误码，且 DB 失败不影响文件投递形态
 * （部分成功语义：调用方拿到 RosterSlot[] 或抛错，自行决定降级）。
 */
import type { RosterSlot } from './types.ts';

export type DbErrorCode =
  | 'DB_UNREACHABLE'
  | 'DB_PERMISSION_DENIED'
  | 'DB_COLUMN_MISSING'
  | 'DB_ENCODING';

export class DbViewError extends Error {
  readonly code: DbErrorCode;
  readonly detail: string;
  constructor(code: DbErrorCode, message: string, detail = '') {
    super(message);
    this.name = 'DbViewError';
    this.code = code;
    this.detail = detail;
  }
}

/** 只读视图期望的列（与 RosterSlot 字段一一对应）。 */
export const ROSTER_VIEW_COLUMNS = [
  'dept_code', 'post', 'staff_id', 'shift_code', 'start_at', 'end_at',
  'practicing_org', 'off_duty', 'capacity', 'contact',
] as const;

export const ROSTER_VIEW_SQL =
  'SELECT dept_code, post, staff_id, shift_code, start_at, end_at, practicing_org, off_duty, capacity, contact FROM duty_roster_view WHERE shift_code = $1';

/** 可注入的查询器签名；真实实现用 pg.Pool.query，测试替身同签名。 */
export type QueryRunner = (sql: string, params: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

export interface DbViewOptions {
  dsn: string;
  shiftCode: string;
  /** 查询超时毫秒（配置化） */
  timeoutMs?: number;
  /** 注入查询器；不传则走真实 pg 客户端 */
  runner?: QueryRunner;
}

/** 把 pg 的 Postgres 错误按 code 分类成可读中文错误码。 */
function classifyPgError(err: unknown): DbViewError {
  const e = err as { code?: string; message?: string };
  const message = e.message ?? String(err);
  // PostgreSQL 错误码：28P01 密码错 / 42501 权限不足 / 42703 列不存在 / 22P05 编码不可转
  if (e.code === '42501' || /permission denied|read-only|只读/i.test(message)) {
    return new DbViewError('DB_PERMISSION_DENIED', '只读账号无权限访问值班表视图', message);
  }
  if (e.code === '42703' || /column .* does not exist|列.*不存在/i.test(message)) {
    return new DbViewError('DB_COLUMN_MISSING', '值班表视图列名变化或缺列', message);
  }
  if (e.code === '22P05' || /untranslatable character|编码/i.test(message)) {
    return new DbViewError('DB_ENCODING', '值班表视图返回非 UTF-8 编码字符', message);
  }
  return new DbViewError('DB_UNREACHABLE', '值班表数据库连不上或查询超时', message);
}

/** 真实 pg 查询器：动态 import，避免无凭据时加载驱动。 */
async function realRunner(dsn: string, timeoutMs: number): Promise<QueryRunner> {
  const { Pool } = await import('pg');
  const pool = new Pool({ connectionString: dsn, connectionTimeoutMillis: timeoutMs, query_timeout: timeoutMs });
  return async (sql, params) => {
    const res = await pool.query(sql, params);
    await pool.end().catch(() => undefined);
    return { rows: res.rows as Record<string, unknown>[] };
  };
}

function toSlot(row: Record<string, unknown>): RosterSlot {
  return {
    dept_code: String(row.dept_code ?? ''),
    post: String(row.post ?? ''),
    staff_id: String(row.staff_id ?? ''),
    shift_code: String(row.shift_code ?? ''),
    start_at: String(row.start_at ?? ''),
    end_at: String(row.end_at ?? ''),
    practicing_org: String(row.practicing_org ?? ''),
    off_duty: row.off_duty === true || row.off_duty === 't' || row.off_duty === '1',
    capacity: Number(row.capacity ?? 0),
    contact: row.contact === null || row.contact === undefined ? null : String(row.contact),
  };
}

/** 从只读视图装载值班表；失败抛 DbViewError（调用方可降级到文件投递）。 */
export async function loadRosterFromView(options: DbViewOptions): Promise<RosterSlot[]> {
  if (!options.dsn && !options.runner) {
    throw new DbViewError('DB_UNREACHABLE', '缺少 $HIS_PG_DSN，值班表视图不可用');
  }
  let runner = options.runner;
  if (!runner) runner = await realRunner(options.dsn, options.timeoutMs ?? 5000);
  let result: { rows: Record<string, unknown>[] };
  try {
    result = await runner(ROSTER_VIEW_SQL, [options.shiftCode]);
  } catch (err) {
    throw classifyPgError(err);
  }
  const rows = result.rows ?? [];
  if (rows.length === 0) return [];
  const firstKeys = Object.keys(rows[0] as object);
  const missingCols = ROSTER_VIEW_COLUMNS.filter((c) => !firstKeys.includes(c));
  if (missingCols.length > 0) {
    throw new DbViewError(
      'DB_COLUMN_MISSING',
      `值班表视图缺列：${missingCols.join('、')}`,
      `实际列：${firstKeys.join('、')}`,
    );
  }
  return rows.map(toSlot);
}
