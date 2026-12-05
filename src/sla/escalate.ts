/**
 * 破线升级与未首响清单（task 9 / 25）：
 * - 破线（超过首响时限未首响）→ 升级到总值班，记录破线时刻与超限时长；
 * - 未首响清单按超限时长倒序；急危重绿色通道置顶（R-P1-10）；
 * - 仅电话通知条目不进自动派单，但仍参与超时统计与清单；
 * - 时限边界：10 分钟整点 / 24 小时整点 / 跨班次（23:50 提出 00:10 交班）/ 下班时段。
 */
import type { DutyRequest } from '../ingest/types.ts';
import type { SlaThresholds } from './thresholds.ts';
import { firstResponseMinutes } from './thresholds.ts';
import { parseLocal, toLocalIso } from '../time.ts';

export interface Breach {
  request_no: string;
  urgency: string;
  raised_at: string;
  limitMinutes: number;
  /** 用于判定的「现在」时刻 */
  at: string;
  breached: boolean;
  /** 超限时长（分钟），未破线为 0 */
  overMinutes: number;
  /** 来源条款 */
  rule_id: string;
  escalation: 'to_duty_officer' | null;
}

/** 判定一条是否破线（边界：恰好等于时限不算破线，超过才算）。 */
export function evaluateBreach(
  req: DutyRequest,
  thresholds: SlaThresholds,
  atIso: string,
): Breach {
  const raised = parseLocal(req.raised_at.replace('T', ' ').replace('+08:00', ''));
  const at = parseLocal(atIso.replace('T', ' ').replace('+08:00', ''));
  const limit = firstResponseMinutes(thresholds, req.urgency);
  const ruleId = req.urgency === '急' || req.urgency === '急危重'
    ? thresholds.firstResponse.rule_id
    : thresholds.nextResponse.rule_id;
  if (!raised || !at) {
    return {
      request_no: req.request_no, urgency: req.urgency, raised_at: req.raised_at,
      limitMinutes: limit, at: atIso, breached: false, overMinutes: 0,
      rule_id: ruleId, escalation: null,
    };
  }
  const elapsedMin = (at.getTime() - raised.getTime()) / 60_000;
  const over = elapsedMin - limit;
  // 恰好整点（over 约 0）不算破线；必须有可容忍的微小浮点误差
  const breached = over > 1e-9;
  return {
    request_no: req.request_no, urgency: req.urgency, raised_at: req.raised_at,
    limitMinutes: limit, at: atIso, breached, overMinutes: breached ? over : 0,
    rule_id: ruleId, escalation: breached ? 'to_duty_officer' : null,
  };
}

export interface UnansweredEntry {
  request_no: string;
  urgency: string;
  overMinutes: number;
  greenChannel: boolean;
  phoneOnly: boolean;
}

/**
 * 未首响清单：只收破线条目，按急危重绿通置顶、其余超限时长倒序。
 * 仅电话通知（contact 缺失在 roster 层标 phoneOnly，这里从 flags 读）仍进清单。
 */
export function unansweredList(
  requests: DutyRequest[],
  thresholds: SlaThresholds,
  atIso: string,
): { entries: UnansweredEntry[]; breaches: Breach[] } {
  const breaches = requests.map((r) => evaluateBreach(r, thresholds, atIso)).filter((b) => b.breached);
  const byNo = new Map(requests.map((r) => [r.request_no, r]));
  const entries = breaches.map((b) => {
    const req = byNo.get(b.request_no)!;
    return {
      request_no: b.request_no,
      urgency: req.urgency,
      overMinutes: b.overMinutes,
      greenChannel: req.urgency === '急危重',
      phoneOnly: req.flags.includes('phone_only'),
    };
  });
  entries.sort((a, b) => {
    if (a.greenChannel !== b.greenChannel) return a.greenChannel ? -1 : 1;
    return b.overMinutes - a.overMinutes;
  });
  return { entries, breaches };
}
