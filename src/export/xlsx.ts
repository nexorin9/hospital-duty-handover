/**
 * 导出三份 .xlsx 清单（task 12）：冻结首行表头 + 自动筛选 + 打印区域（横向、按列宽）。
 * - 移交清单字段与 HandoverEntry 一致，超时限条目置顶标红，床旁交班单列一区；
 * - 未首响清单按超限倒序；
 * - 待人工清单：needs_human / degraded / no_assignee 三类各带原因。
 */
import ExcelJS from 'exceljs';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DutyRequest, HandoverEntry } from '../ingest/types.ts';
import type { UnansweredEntry } from '../sla/escalate.ts';
import { partitionBedside } from '../handover/bedside.ts';
import { formatDuration } from '../time.ts';
import { TOKENS_JSON } from '../ui/paths.ts';

/** ExcelJS 的 ARGB 也从令牌真源构造，源码里无裸色值。 */
interface TokensColor { color: Record<string, Record<string, string>> }
const tokenDoc = JSON.parse(readFileSync(TOKENS_JSON, 'utf8')) as TokensColor;
/** 浅色档（报告页/打印与 xlsx 同档），#RRGGBB → FF RRGGBB。 */
function argb(role: string): string {
  const light = tokenDoc.color.light ?? {};
  const hex = light[role];
  if (!hex) throw new Error(`令牌缺浅色档语义位 ${role}`);
  return `FF${hex.replace('#', '').toUpperCase()}`;
}
function fill(role: string) {
  return { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: argb(role) } };
}
const HEADER_FILL = fill('text');
const RED_FILL = fill('danger-soft');
const BEDSIDE_FILL = fill('warning-soft');

/** 建一张表：冻结首行、自动筛选、打印区域、列宽。 */
function setupSheet(sheet: ExcelJS.Worksheet, headers: string[], widths: number[]): void {
  const head = sheet.addRow(headers);
  head.eachCell((cell) => {
    cell.fill = HEADER_FILL;
    cell.font = { bold: true, color: { argb: argb('surface') }, size: 11 };
    cell.alignment = { vertical: 'middle' };
  });
  head.height = 28;
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: headers.length },
  };
  widths.forEach((w, i) => { sheet.getColumn(i + 1).width = w; });
  sheet.pageSetup = {
    orientation: 'landscape',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    paperSize: 9, // A4
  };
}

export interface HandoverExportInput {
  entries: HandoverEntry[];
  requests: DutyRequest[];
  /** 未闭环且已超时限的请求号（置顶标红） */
  overdueNos: Set<string>;
  shiftLabel: string;
}

/** 移交清单：床旁交班区置顶 + 普通区，超时限标红，末尾留签字栏。 */
export function buildHandoverSheet(sheet: ExcelJS.Worksheet, input: HandoverExportInput): void {
  const headers = ['请求号', '责任人', '已耗时', '依据条款', '下一班动作', '交班签字', '接班签字', '交班时刻', '交班分区'];
  setupSheet(sheet, headers, [22, 12, 12, 18, 34, 14, 14, 24, 14]);
  const byNo = new Map(input.requests.map((r) => [r.request_no, r]));
  const { bedside, regular } = partitionBedside(input.requests);
  const ordered = [...bedside, ...regular];
  for (const req of ordered) {
    const entry = input.entries.find((e) => e.request_no === req.request_no);
    // 依据条款取专册条目的合并依据（分类依据 + R-P1-08），保证每条可回查；
    // 条目缺失时退回请求的分类依据，不凭空造条款。
    const basisRefs = entry?.basis_refs?.length ? entry.basis_refs : req.basis_refs;
    const row = sheet.addRow([
      req.request_no,
      entry?.assignee ?? req.assignee ?? '',
      entry ? formatDuration(entry.elapsed_ms) : '—',
      basisRefs.map((b) => `${b.rule_id} ${b.clause}`).join(' / '),
      entry?.next_shift_action ?? '',
      entry?.handover_signature ?? '（待签）',
      entry?.takeover_signature ?? '（待签）',
      entry?.handover_at ?? '',
      bedside.includes(req) ? '床旁交班' : '常规',
    ]);
    if (input.overdueNos.has(req.request_no)) {
      row.eachCell((cell) => { cell.fill = RED_FILL; });
    } else if (bedside.includes(req)) {
      row.eachCell((cell) => { cell.fill = BEDSIDE_FILL; });
    }
  }
  // 签字栏：表尾留空行供打印后手签
  sheet.addRow([]);
  const sign = sheet.addRow(['交班人签字：____________', '', '', '', '', '接班人签字：____________']);
  sign.font = { bold: true };
}

/** 未首响清单：按超限倒序 + 绿通标记。 */
export function buildUnansweredSheet(sheet: ExcelJS.Worksheet, entries: UnansweredEntry[]): void {
  setupSheet(sheet, ['请求号', '紧急度', '超限时长(分)', '绿色通道', '电话通知', '升级'], [22, 12, 16, 12, 12, 12]);
  for (const e of entries) {
    sheet.addRow([
      e.request_no, e.urgency, Math.round(e.overMinutes),
      e.greenChannel ? '是（置顶）' : '否', e.phoneOnly ? '仅电话通知' : '否', '升级至总值班',
    ]);
  }
}

export interface ManualItem {
  request_no: string;
  kind: 'needs_human' | 'degraded' | 'no_assignee';
  reason: string;
}

/** 待人工清单：三类各带原因。 */
export function buildManualSheet(sheet: ExcelJS.Worksheet, items: ManualItem[]): void {
  setupSheet(sheet, ['请求号', '类别', '原因', '处置'], [22, 16, 50, 30]);
  const label: Record<ManualItem['kind'], string> = {
    needs_human: '需人工确认', degraded: '模型降级', no_assignee: '无候选责任',
  };
  for (const i of items) {
    sheet.addRow([i.request_no, label[i.kind], i.reason, '交总值班在交班会上确认']);
  }
}

/** 写三份清单到一个 .xlsx（三个 sheet）。 */
export async function writeXlsx(
  path: string,
  input: HandoverExportInput,
  unanswered: UnansweredEntry[],
  manual: ManualItem[],
): Promise<void> {
  const wb = new ExcelJS.Workbook();
  wb.creator = '总值班受理交接系统';
  wb.created = new Date();
  buildHandoverSheet(wb.addWorksheet('跨班移交清单'), input);
  buildUnansweredSheet(wb.addWorksheet('未首响清单'), unanswered);
  buildManualSheet(wb.addWorksheet('待人工清单'), manual);
  mkdirSync(dirname(path), { recursive: true });
  await wb.xlsx.writeFile(path);
}
