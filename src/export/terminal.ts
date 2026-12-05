/**
 * 终端渲染：交班前 30 分钟，交班人看到的画面就是交付面之一。
 * 本轮先落「运行摘要 + 判定表 + 脏行清单」三段；语义色与七态在任务 2 / 34 接入令牌。
 */

import type { DutyRequest, RowIssue } from '../ingest/types.ts';
import { padDisplay } from './width.ts';

export interface RunSummaryInput {
  /** 班次标签，如「夜班」 */
  shiftLabel: string;
  /** 班次窗口，如 2026-11-18T20:00:00+08:00 ~ 2026-11-19T08:00:00+08:00 */
  windowText: string;
  /** 数据来源说明 */
  sourceText: string;
  totalRows: number;
  accepted: number;
  skipped: number;
  recovered: number;
  recoveredLines: number[];
  issues: RowIssue[];
  requests: DutyRequest[];
  /** 依据命中计数 */
  basisHits: { rule_id: string; clause: string; count: number }[];
  /** 产物路径 */
  artifacts: { label: string; path: string }[];
  /** 判定表最多显示多少行 */
  maxRows?: number;
}

const RULE_TITLE: Record<string, string> = {
  'R-P1-09': '急/普通会诊首响时限',
  'R-P1-10': '急危重绿色通道',
};

export function renderRunSummary(input: RunSummaryInput): string {
  const maxRows = input.maxRows ?? 12;
  const lines: string[] = [];

  lines.push(`总值班受理交接 · ${input.shiftLabel}`);
  lines.push(`班次窗口  ${input.windowText}`);
  lines.push(`数据来源  ${input.sourceText}`);
  lines.push('');

  // 一、总量与异常数先行
  const abnormal = input.skipped + input.recovered;
  lines.push(
    `读入 ${input.totalRows} 条 · 有效 ${input.accepted} 条 · 异常 ${abnormal} 条` +
      `（跳过 ${input.skipped} · 转码保留 ${input.recovered}` +
      `${input.recovered > 0 ? ` 行 ${input.recoveredLines.join(',')}` : ''}）`,
  );
  lines.push('');

  // 二、依据命中
  if (input.basisHits.length > 0) {
    lines.push('制度依据命中');
    for (const hit of input.basisHits) {
      const title = RULE_TITLE[hit.rule_id] ?? '';
      lines.push(`  ${hit.rule_id} ${hit.clause} ${title} — ${hit.count} 条`);
    }
    lines.push('');
  }

  // 三、判定表
  lines.push('值班事项判定');
  const cols = [
    { title: '请求号', width: 20 },
    { title: '登记时间', width: 17 },
    { title: '科室', width: 10 },
    { title: '事项', width: 22 },
    { title: '类别', width: 12 },
    { title: '紧急度', width: 8 },
    { title: '依据', width: 18 },
  ];
  lines.push(
    '  ' +
      cols.map((c) => padDisplay(c.title, c.width)).join('  '),
  );
  lines.push('  ' + cols.map((c) => '─'.repeat(c.width)).join('  '));

  for (const req of input.requests.slice(0, maxRows)) {
    const basis = req.basis_refs.map((b) => b.rule_id).join('/') || '—';
    const row = [
      padDisplay(req.request_no, cols[0]!.width),
      padDisplay(req.raised_at.replace('T', ' ').replace('+08:00', ''), cols[1]!.width),
      padDisplay(req.requester_dept ?? '—', cols[2]!.width),
      padDisplay(req.raw_text, cols[3]!.width),
      padDisplay(req.category, cols[4]!.width),
      padDisplay(req.urgency, cols[5]!.width),
      padDisplay(basis, cols[6]!.width),
    ];
    lines.push('  ' + row.join('  '));
  }
  if (input.requests.length > maxRows) {
    lines.push(`  …（另有 ${input.requests.length - maxRows} 条，见导出清单）`);
  }
  lines.push('');

  // 四、依据原句：交班人不用离开屏幕去翻制度
  const withBasis = input.requests.filter((r) => r.basis_refs.length > 0).slice(0, 3);
  if (withBasis.length > 0) {
    lines.push('依据原句（点回条款）');
    for (const req of withBasis) {
      for (const ref of req.basis_refs) {
        lines.push(`  ${req.request_no}  ${ref.rule_id} ${ref.clause}`);
        lines.push(`    「${ref.quote}」`);
      }
    }
    lines.push('');
  }

  // 五、脏行清单：跳过的行逐条给原因
  if (input.issues.length > 0) {
    lines.push('跳过行清单（不计入门单，逐条给原因）');
    for (const issue of input.issues) {
      lines.push(`  第 ${issue.line_no} 行  ${issue.code}  ${issue.detail}`);
    }
    lines.push('');
  }

  // 六、产物
  lines.push('产物');
  for (const art of input.artifacts) {
    lines.push(`  ${padDisplay(art.label, 16)} ${art.path}`);
  }

  return lines.join('\n');
}

// ── task 34：语义色渲染 + 三态（全部走 tokens.ts 语义位，源码无裸色值） ──
import { paint, ICONS, type TerminalRole } from '../ui/tokens.ts';

/** 紧急度 → 语义位（颜色之外同时带文字标签，不靠颜色单独承载含义）。 */
export function urgencyRole(urgency: string): TerminalRole {
  if (urgency === '急危重') return 'danger';
  if (urgency === '急') return 'warning';
  return 'text-muted';
}

/** 语义色状态表格：未闭环超时限标红置顶、急危重带绿通文字标记。 */
export interface StatusRow {
  request_no: string;
  urgency: string;
  status: string;
  overdue: boolean;
  greenChannel: boolean;
}

export function renderStatusTable(rows: StatusRow[]): string {
  const out: string[] = [];
  const sorted = [...rows].sort((a, b) => {
    if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
    if (a.greenChannel !== b.greenChannel) return a.greenChannel ? -1 : 1;
    return 0;
  });
  for (const r of sorted) {
    const role: TerminalRole = r.overdue ? 'danger' : urgencyRole(r.urgency);
    const tag = r.overdue
      ? paint(role, `[${ICONS.overdue.label}]`, { bold: true })
      : r.greenChannel
        ? paint('success', `[绿通]`)
        : paint('text-muted', `[${r.status}]`);
    out.push(`${padDisplay(r.request_no, 22)} ${tag} ${paint(role, r.urgency)}`);
  }
  return out.join('\n');
}

/** 三态：空态给下一步动作、错态给原因 + 处置 + 重跑命令、加载态给进度行与骨架。 */
export type TerminalState = 'empty' | 'error' | 'loading';

export function renderThreeStates(
  state: TerminalState,
  detail: { reason?: string; action?: string; rerun?: string } = {},
): string {
  if (state === 'empty') {
    return [
      paint('info', ICONS.pendingHuman.label + ' 本班没有未闭环事项'),
      '  下一步：确认投递目录 inbox/<日期-班次>/ 下有 requests.csv，或 OA 接口该班次为空。',
    ].join('\n');
  }
  if (state === 'error') {
    return [
      paint('danger', `[错误] ${detail.reason ?? '取数失败'}`),
      `  处置：${detail.action ?? '检查接口配置后重跑'}`,
      `  重跑：${detail.rerun ?? 'npm run duty:handover -- --inbox <班次目录> --out <输出目录>'}`,
    ].join('\n');
  }
  return [
    paint('accent', '正在跑批…'),
    '  ' + paint('text-muted', '░░░░░░░░░░ 读取值班登记与值班表'),
    '  ' + paint('text-muted', '░░░░░░░░░░ 制度判定与容量派单'),
    '  ' + paint('text-muted', '░░░░░░░░░░ 生成导出包'),
  ].join('\n');
}
