/**
 * 导出报告页（package.html）骨架。
 *
 * 本任务只做**容器**：版式、表头、数据行骨架、空态 / 错态 / 加载态三态齐备，
 * 样式全部引用 design-system/default/tokens.css 的变量，不接业务逻辑
 * （读状态、算派单、填真实条目在后续任务里接）。
 *
 * 纪律：
 * - 一屏一个主角 —— 主角是「未闭环且已超时限」那一栏，其余是支撑；
 * - 七态齐备 —— 默认 / 悬停 / 按下 / 焦点可见 / 禁用 / 加载 / 空与错；
 * - 打印优先 —— 打印样式在 report.css 的 @media print 里，只留签字栏与表格。
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { REPORT_CSS, TOKENS_CSS } from '../ui/paths.ts';

/** 报告页要呈现的四种状态。 */
export type ReportState = 'data' | 'empty' | 'error' | 'loading';

export interface ReportSkeletonOptions {
  /** 当前状态，默认 data */
  state?: ReportState;
  /** 页面主标题 */
  title?: string;
  /** 班次说明（放在标题下方） */
  shift?: string;
  /** 主角区数字：未闭环且已超时限的条数 */
  overdueCount?: number;
  /** 页脚口径说明 */
  footnote?: string;
}

/** 骨架阶段的数据行占位：形状与最终表格一致，内容为占位文字。 */
const SKELETON_ROWS = [
  {
    request_no: 'DR-20261118-夜-002',
    dept: '心内科',
    item: '夜间会诊申请，床号待补',
    urgency: '急',
    owner: '当班主诊',
    elapsed: '0:35',
    basis: 'R-P1-09 三(2)-2',
    action: '接班后 10 分钟内到位并回报',
    sign_from: '',
    sign_to: '',
  },
  {
    request_no: 'DR-20261118-夜-007',
    dept: '骨科',
    item: '急诊开台申请',
    urgency: '急危重',
    owner: '当班主诊',
    elapsed: '1:12',
    basis: 'R-P1-10 三(2)-2',
    action: '床旁交班，接班人当面核对',
    sign_from: '',
    sign_to: '',
  },
  {
    request_no: 'DR-20261118-夜-011',
    dept: '呼吸科',
    item: '血制品领用协调',
    urgency: '普通',
    owner: '当班护士长',
    elapsed: '2:40',
    basis: 'R-P1-09 三(2)-2',
    action: '下一班上午跟进领用回执',
    sign_from: '',
    sign_to: '',
  },
];

const COLUMNS = [
  { key: 'request_no', title: '请求号', cls: 'mono' },
  { key: 'dept', title: '提出科室', cls: '' },
  { key: 'item', title: '事项', cls: 'truncate' },
  { key: 'urgency', title: '紧急度', cls: '' },
  { key: 'owner', title: '责任人', cls: '' },
  { key: 'elapsed', title: '已耗时', cls: 'num' },
  { key: 'basis', title: '依据条款', cls: 'basis' },
  { key: 'action', title: '下一班动作', cls: 'truncate' },
  { key: 'sign_from', title: '交班签字', cls: '' },
  { key: 'sign_to', title: '接班签字', cls: '' },
] as const;

/** HTML 转义：登记原文含引号与尖括号，必须转义后再进页面。 */
function esc(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 紧急度 → 状态标记的语义类（颜色之外同时带文字，不靠颜色单独承载含义）。 */
function urgencyTag(urgency: string): string {
  const variant =
    urgency === '急危重' ? 'danger' : urgency === '急' ? 'warning' : 'muted';
  return `<span class="tag tag--${variant}">${esc(urgency)}</span>`;
}

/** 读取设计资产（令牌 + 报告页样式），内联进单文件报告页，便于离线打印与转发。 */
function readDesignAssets(): string {
  const tokens = readFileSync(TOKENS_CSS, 'utf8');
  const report = readFileSync(REPORT_CSS, 'utf8');
  return `${tokens}\n${report}`;
}

function renderStateBlocks(active: ReportState): string {
  const loading = `
    <div class="state state--loading"${active === 'loading' ? '' : ' hidden'}>
      <h3 class="state__title">正在跑批</h3>
      <p class="state__body">正在读取值班登记与值班表、跑制度判定与容量派单；预计 40–90 秒。</p>
      <div class="skeleton" aria-hidden="true">
        <div class="skeleton__row"></div>
        <div class="skeleton__row"></div>
        <div class="skeleton__row"></div>
      </div>
    </div>`;

  const empty = `
    <div class="state state--empty"${active === 'empty' ? '' : ' hidden'}>
      <h3 class="state__title">本班次没有登记到值班请求</h3>
      <p class="state__body">
        请确认投递目录 inbox/&lt;日期-班次&gt;/ 下是否有 requests.csv，或 OA 登记接口该班次是否为空。
      </p>
      <button class="state__action" type="button">重新跑一次本班次</button>
    </div>`;

  const error = `
    <div class="state state--error"${active === 'error' ? '' : ' hidden'}>
      <h3 class="state__title">值班表取数失败，本班派单已阻断</h3>
      <p class="state__body">
        错误码 DB_UNREACHABLE / DB_PERMISSION_DENIED / DB_COLUMN_MISSING：值班表只读视图取数失败，
        按制度不得在无值班表的情况下派单。已取到的文件投递部分照常出单。
      </p>
      <button class="state__action" type="button">检查接口后重跑</button>
    </div>`;

  return `${loading}\n${empty}\n${error}`;
}

function renderTable(): string {
  const head = COLUMNS.map((col) => `<th scope="col">${esc(col.title)}</th>`).join('');
  const body = SKELETON_ROWS.map((row) => {
    const cells = COLUMNS.map((col) => {
      const raw = row[col.key];
      const cls = col.cls ? ` class="${col.cls}"` : '';
      if (col.key === 'urgency') {
        return `<td>${urgencyTag(raw)}</td>`;
      }
      return `<td${cls}>${esc(raw)}</td>`;
    }).join('');
    return `<tr>${cells}</tr>`;
  }).join('');

  return `
    <div class="ledger-wrap">
      <table class="ledger">
        <caption>跨班移交清单 · 未闭环事项逐条核对后由交班人与接班人双签</caption>
        <thead><tr>${head}</tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>`;
}

/** 渲染报告页骨架。 */
export function renderReportSkeleton(options: ReportSkeletonOptions = {}): string {
  const state = options.state ?? 'data';
  const title = options.title ?? '跨班移交清单';
  const shift = options.shift ?? '2026-11-18 夜班 · 20:00–08:00';
  const overdue = options.overdueCount ?? 0;
  const footnote =
    options.footnote ??
    '口径：已耗时自登记时刻算至交班时刻；依据条款只取制度依据表内的条目，模型不生成条款。';

  return `<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
${readDesignAssets()}
</style>
</head>
<body>
<main class="page">
  <header class="page-head">
    <div class="page-head__title">
      <span class="page-head__mark" aria-hidden="true"></span>
      <div>
        <h1>${esc(title)}</h1>
        <p class="page-head__desc">${esc(shift)}</p>
      </div>
    </div>
    <p class="page-head__meta">打印后逐条勾选 · 交班人与接班人双签</p>
  </header>

  <section class="lead" aria-labelledby="lead-label">
    <p class="lead__label" id="lead-label">未闭环且已超时限</p>
    <p class="lead__count">${overdue}</p>
    <p class="lead__hint">这一栏是本班的唯一主角：超时限的条目排在最前，未闭环事项不得口头带过。</p>
  </section>

  <section class="section" aria-labelledby="ledger-title">
    <div class="section__head">
      <h2 class="section__title" id="ledger-title">未闭环事项</h2>
      <p class="section__note">每条含责任人、已耗时、依据条款与下一班动作</p>
    </div>
${renderStateBlocks(state)}
${state === 'data' ? renderTable() : ''}
  </section>

  <footer class="foot">
    <p>${esc(footnote)}</p>
  </footer>
</main>
</body>
</html>
`;
}

/** 渲染并落盘报告页（离线单文件，便于打印与转发）。 */
export function writeReportSkeleton(
  path: string,
  options: ReportSkeletonOptions = {},
): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, renderReportSkeleton(options), 'utf8');
}

// ── task 35：真实数据绑定（未闭环超时限置顶 + 每条可展开依据原句） ────────
import type { DutyRequest, HandoverEntry } from '../ingest/types.ts';
import { formatDuration } from '../time.ts';

export interface BoundReportInput {
  title?: string;
  shift?: string;
  requests: DutyRequest[];
  entries: HandoverEntry[];
  overdueNos: Set<string>;
}

function boundRows(input: BoundReportInput): string {
  const byNo = new Map(input.entries.map((e) => [e.request_no, e]));
  const sorted = [...input.requests].sort((a, b) => {
    const ao = input.overdueNos.has(a.request_no) ? 1 : 0;
    const bo = input.overdueNos.has(b.request_no) ? 1 : 0;
    if (ao !== bo) return bo - ao;
    if (a.urgency === '急危重' && b.urgency !== '急危重') return -1;
    return 0;
  });
  if (sorted.length === 0) {
    return `<div class="state state--empty"><h3 class="state__title">本班没有未闭环事项</h3><p class="state__body">下一步：确认投递目录与 OA 接口该班次登记。</p></div>`;
  }
  return sorted.map((req) => {
    const e = byNo.get(req.request_no);
    const cls = input.overdueNos.has(req.request_no) ? ' class="row-overdue"' : '';
    // 依据条款取专册条目的合并依据（分类依据 + R-P1-08 专册双签），保证每条可回查；
    // 条目缺失时退回请求的分类依据，不凭空造条款。
    const basisRefs = e?.basis_refs?.length ? e.basis_refs : req.basis_refs;
    const basis = basisRefs.map((b) =>
      `<button class="basis-toggle" type="button" aria-expanded="false" aria-controls="basis-${esc(req.request_no)}">${esc(b.rule_id)} ${esc(b.clause)}</button>` +
      `<span class="basis-quote" id="basis-${esc(req.request_no)}" hidden>「${esc(b.quote)}」</span>`,
    ).join(' ') || '—';
    return `<tr${cls}>
      <td class="mono">${esc(req.request_no)}</td>
      <td>${esc(req.requester_dept ?? '—')}</td>
      <td class="truncate" title="${esc(req.raw_text)}">${esc(req.raw_text)}</td>
      <td>${urgencyTag(req.urgency)}</td>
      <td>${esc(e?.assignee ?? req.assignee ?? '待派')}</td>
      <td class="num">${esc(e ? formatDuration(e.elapsed_ms) : '—')}</td>
      <td class="basis">${basis}</td>
      <td class="truncate">${esc(e?.next_shift_action ?? '交总值班确认')}</td>
      <td>${esc(e?.handover_signature ?? '（待签）')}</td>
      <td>${esc(e?.takeover_signature ?? '（待签）')}</td>
    </tr>`;
  }).join('');
}

/** 渲染绑定真实数据的报告页（单文件、离线可打印）。 */
export function renderBoundReport(input: BoundReportInput): string {
  const overdue = input.overdueNos.size;
  const state: ReportState = input.requests.length === 0 ? 'empty' : 'data';
  const head = COLUMNS.map((col) => `<th scope="col">${esc(col.title)}</th>`).join('');
  return `<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(input.title ?? '跨班移交清单')}</title>
<style>
${readDesignAssets()}
</style>
</head>
<body>
<main class="page">
  <header class="page-head">
    <div class="page-head__title">
      <span class="page-head__mark" aria-hidden="true"></span>
      <div>
        <h1>${esc(input.title ?? '跨班移交清单')}</h1>
        <p class="page-head__desc">${esc(input.shift ?? '')}</p>
      </div>
    </div>
    <p class="page-head__meta">打印后逐条勾选 · 交班人与接班人双签</p>
  </header>
  <section class="lead" aria-labelledby="lead-label">
    <p class="lead__label" id="lead-label">未闭环且已超时限</p>
    <p class="lead__count">${overdue}</p>
    <p class="lead__hint">本班唯一主角：超时限条目排在最前，未闭环事项不得口头带过。</p>
  </section>
  <section class="section" aria-labelledby="ledger-title">
    <div class="section__head">
      <h2 class="section__title" id="ledger-title">未闭环事项</h2>
      <p class="section__note">每条含责任人、已耗时、依据条款与下一班动作；点条款号展开原句</p>
    </div>
    <div class="ledger-wrap">
      <table class="ledger">
        <caption>跨班移交清单 · 逐条核对后双签</caption>
        <thead><tr>${head}</tr></thead>
        <tbody>${boundRows(input)}</tbody>
      </table>
    </div>
  </section>
  <footer class="foot">
    <p>口径：已耗时自登记时刻算至交班时刻；依据条款只取制度依据表内的条目。</p>
  </footer>
</main>
<script>
document.querySelectorAll('.basis-toggle').forEach(function (btn) {
  btn.addEventListener('click', function () {
    var target = document.getElementById(btn.getAttribute('aria-controls'));
    if (!target) return;
    var open = btn.getAttribute('aria-expanded') === 'true';
    btn.setAttribute('aria-expanded', open ? 'false' : 'true');
    target.hidden = open;
  });
});
</script>
</body>
</html>
`;
}

/** 渲染并落盘绑定报告页。 */
export function writeBoundReport(path: string, input: BoundReportInput): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, renderBoundReport(input), 'utf8');
}
