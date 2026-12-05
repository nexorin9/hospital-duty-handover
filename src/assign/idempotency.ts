/**
 * 派单幂等与并发串行（task 23）：
 * - 幂等键三段式 sha256(request_no|channel|raised_at)，重复投递跳过并计重复数；
 * - 单写者锁 out/<班次>/.assign.lock（锁内二次校验）；
 * - 落盘前重读 state.json，版本不一致中止并提示重跑。
 */
import { existsSync, mkdirSync, openSync, closeSync, unlinkSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { idempotencyKey } from '../ingest/normalize.ts';
import type { DutyRequest } from '../ingest/types.ts';
import { readState, writeState, statePath, type PersistedState } from '../state/store.ts';

export interface DedupResult {
  fresh: DutyRequest[];
  duplicates: string[];
}

/** 按幂等键去重；已在 state.consumedKeys 或本批重复的跳过。 */
export function deduplicate(requests: DutyRequest[], state: PersistedState): DedupResult {
  const seen = new Set(state.consumedKeys);
  const fresh: DutyRequest[] = [];
  const duplicates: string[] = [];
  for (const r of requests) {
    const key = r.idempotency_key || idempotencyKey(r.request_no, r.channel, r.raised_at);
    if (seen.has(key)) {
      duplicates.push(r.request_no);
      continue;
    }
    seen.add(key);
    fresh.push(r);
  }
  return { fresh, duplicates };
}

/** 单写者锁：用 O_EXCL 创建锁文件；拿不到锁抛错（第二个跑批被拒）。 */
export class AssignLock {
  private readonly lockPath: string;
  private acquired = false;

  constructor(outDir: string) {
    mkdirSync(outDir, { recursive: true });
    this.lockPath = join(outDir, '.assign.lock');
  }

  acquire(): void {
    try {
      const fd = openSync(this.lockPath, 'wx');
      writeFileSync(fd, String(process.pid), 'utf8');
      closeSync(fd);
      this.acquired = true;
    } catch {
      throw new Error(`另一跑批正在写该班次（锁文件 ${this.lockPath} 已存在），请稍后重跑`);
    }
  }

  release(): void {
    if (this.acquired && existsSync(this.lockPath)) unlinkSync(this.lockPath);
    this.acquired = false;
  }
}

/**
 * 落盘前重读：把传入的 state 快照与磁盘当前内容比对，
 * 不一致（另一进程改过）则中止，提示重跑。
 */
export function assertStateUnchanged(outDir: string, snapshot: PersistedState): void {
  const path = statePath(outDir);
  if (!existsSync(path)) {
    if (snapshot.consumedKeys.length > 0 || snapshot.chain.length > 0) {
      throw new Error('state.json 在跑批期间被删除，请重跑');
    }
    return;
  }
  const disk = readFileSync(path, 'utf8');
  const snapshotStr = `${JSON.stringify(snapshot, null, 2)}\n`;
  if (disk !== snapshotStr) {
    throw new Error('state.json 在跑批期间被另一进程修改，请重跑本班次以基于最新状态派单');
  }
}

/** 写入时把本批幂等键并入 consumedKeys。 */
export function withConsumedKeys(state: PersistedState, requests: DutyRequest[]): PersistedState {
  const keys = new Set(state.consumedKeys);
  for (const r of requests) {
    keys.add(r.idempotency_key || idempotencyKey(r.request_no, r.channel, r.raised_at));
  }
  return { ...state, consumedKeys: [...keys] };
}

export { readState, writeState };
