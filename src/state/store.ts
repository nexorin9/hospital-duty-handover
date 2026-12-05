/**
 * 落盘状态（task 10 / 8）：state.json 原子写（临时文件 + rename），
 * 保存派单轮转游标、请求状态与移交链。移交链只增不改。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DutyStatus } from '../ingest/types.ts';

export interface ChainRecord {
  request_no: string;
  from: string | null;
  to: string | null;
  at: string;
  clause: string | null;
  reason: string;
}

export interface PersistedState {
  version: number;
  /** 每岗轮转游标（staff_id → 累计派单序号，用于可复算轮转） */
  cursors: Record<string, number>;
  /** 每 staff_id 已派计数 */
  assignedCount: Record<string, number>;
  /** 请求状态表 */
  status: Record<string, DutyStatus>;
  /** 移交链：只增不改 */
  chain: ChainRecord[];
  /** 已消费的幂等键 */
  consumedKeys: string[];
}

export function emptyState(): PersistedState {
  return { version: 1, cursors: {}, assignedCount: {}, status: {}, chain: [], consumedKeys: [] };
}

export function statePath(outDir: string): string {
  return join(outDir, 'state.json');
}

/** 读 state.json；不存在返回空状态（不报错，首次跑批）。 */
export function readState(outDir: string): PersistedState {
  const path = statePath(outDir);
  if (!existsSync(path)) return emptyState();
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<PersistedState>;
  return {
    version: parsed.version ?? 1,
    cursors: parsed.cursors ?? {},
    assignedCount: parsed.assignedCount ?? {},
    status: parsed.status ?? {},
    chain: parsed.chain ?? [],
    consumedKeys: parsed.consumedKeys ?? [],
  };
}

/** 原子写：先写 tmp 再 rename，避免中途崩溃留下半截 JSON。 */
export function writeState(outDir: string, state: PersistedState): void {
  mkdirSync(dirname(statePath(outDir)), { recursive: true });
  const tmp = `${statePath(outDir)}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  renameSync(tmp, statePath(outDir));
}

/** 追加移交链一行（只增不改，历史行不动）。 */
export function appendChain(state: PersistedState, record: ChainRecord): PersistedState {
  return { ...state, chain: [...state.chain, record] };
}
