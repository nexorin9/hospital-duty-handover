/**
 * 错误码字典（task 36）：每个错误码配中文含义 / 触发条件 / 处置建议。
 * 要求：代码里被抛出的码全部在此登记（无孤儿码），字典里的码也都能被触发（无空登记）。
 */
export interface CodeEntry {
  code: string;
  meaning: string;
  trigger: string;
  action: string;
}

export const ERROR_CODES: CodeEntry[] = [
  { code: 'ENC_UNKNOWN', meaning: '文件编码无法判定', trigger: '某行既非 UTF-8 也非 GB18030', action: '人工确认导出编码设置，候选 UTF-8 / GBK / GB18030' },
  { code: 'COLUMN_MISSING', meaning: '登记表缺必需列', trigger: '表头缺登记时间 / 事项 / 原文任一列', action: '按实际表头补列后重投，错误体已列实际表头' },
  { code: 'ROW_FIELD_MISSING', meaning: '数据行字段数不足', trigger: '某行字段数少于表头', action: '补齐该行缺列，或确认是否被导出串行截断' },
  { code: 'ROW_FIELD_EXTRA', meaning: '数据行字段数超出', trigger: '某行字段数多于表头', action: '检查是否含多余分隔符，修正后重投' },
  { code: 'EMPTY_KEY_FIELD', meaning: '关键字段为空', trigger: '登记时间 / 事项 / 原文为空', action: '补登记要素后重投，不猜内容' },
  { code: 'OVERLONG_TEXT', meaning: '原文超长', trigger: `原文超过长度上限`, action: '按超长拒收并计数，不静默截断、不整批丢弃' },
  { code: 'TIME_PARSE_ERROR', meaning: '登记时间无法解析', trigger: '时间格式不符合「年-月-日 时:分」', action: '修正时间格式后重投' },
  { code: 'TIME_OUT_OF_WINDOW', meaning: '登记时刻在班次窗口外', trigger: '登记时间不在本班次 20:00–08:00 等窗口内', action: '确认是否投错班次目录，跨零点凌晨属次日' },
  { code: 'TIME_REVERSED', meaning: '登记时间倒挂', trigger: '原文事件时刻晚于登记时刻', action: '核对登记时间与事件时刻，修正后重投' },
  { code: 'SHIFT_UNKNOWN', meaning: '班次代号未知', trigger: '投递目录名末段不是 日 / 小夜 / 夜', action: '按 <日期>-<班次> 重命名目录' },
  { code: 'BASIS_INVALID', meaning: '制度依据表结构不合法', trigger: 'basis.yaml 缺 rules 或规则缺字段', action: '修正依据表字段，条款原句只能来自语料' },
  { code: 'DB_UNREACHABLE', meaning: '值班表数据库连不上', trigger: 'DSN 错 / 网络不通 / 查询超时', action: '检查 HIS_PG_DSN 与内网连通；文件投递部分照常出单' },
  { code: 'DB_PERMISSION_DENIED', meaning: '只读账号无权限', trigger: '账号对 duty_roster_view 无 SELECT 权限', action: '联系信息科授予只读视图权限' },
  { code: 'DB_COLUMN_MISSING', meaning: '值班表视图缺列', trigger: '视图列名变化或缺字段', action: '按实际列修正适配器映射后重跑' },
  { code: 'DB_ENCODING', meaning: '值班表视图编码错', trigger: '返回非 UTF-8 字符', action: '检查视图字段编码设置' },
  { code: 'HTTP_TIMEOUT', meaning: 'HTTP 请求超时', trigger: 'OA 读 / HIS 写超过时限', action: '写路径用幂等键再探一次，不要重复发起新请求' },
  { code: 'HTTP_4XX', meaning: 'HTTP 4xx', trigger: '请求被拒 / 未授权 / 资源不存在', action: '透传错误码与错误体摘要，核对凭据与参数' },
  { code: 'HTTP_5XX', meaning: 'HTTP 5xx 退避耗尽', trigger: '服务端持续 5xx，退避 2 次仍失败', action: '进 writeback_failed 清单，稍后重放' },
  { code: 'HTTP_UNREACHABLE', meaning: 'HTTP 端点不可达', trigger: '连接失败 / DNS 解析失败', action: '检查内网连通与端点地址，失败进清单不静默' },
  { code: 'CREDENTIAL_MISSING', meaning: '出站凭据缺失', trigger: 'HIS_BASE_URL / HIS_API_TOKEN 未配置', action: '按 .env.example 配置环境变量，禁止硬编码' },
  { code: 'MODEL_UNREACHABLE', meaning: '模型端点不可达', trigger: '连接失败 / 缺环境变量', action: '按降级路径处理：状态停 open，needs_human，不自动派单' },
  { code: 'SCHEMA_INVALID', meaning: '模型输出不符结构化契约', trigger: '结构化输出缺字段 / 类型错 / 非 JSON', action: '按降级路径处理，不解析自由文本' },
  { code: 'no_duty_officer', meaning: '缺总值班岗（R-P1-02）', trigger: '值班表无 post=总值班', action: '补齐总值班岗后重跑；本班派单已阻断' },
  { code: 'coverage_gap', meaning: '岗位覆盖缺口（R-P1-01/03）', trigger: '四类岗位缺类，或时刻 t 无人在班', action: '补岗或改派，缺口条目进待人工清单' },
  { code: 'no_assignee', meaning: '无自动派单候选', trigger: '候选集为空或容量用尽', action: '进待人工清单，由总值班指定责任人' },
  { code: 'missing_signature', meaning: '缺交接班签字（R-P1-08）', trigger: '交班 / 接班签字任一为空', action: '双方补签后方可置 handed_over；状态停在 assigned' },
  { code: 'ambiguous_signature', meaning: '同一人既交又接', trigger: '交班人 = 接班人', action: '重新指定不同的接班人，拒绝本次移交' },
  { code: 'ILLEGAL_TRANSITION', meaning: '非法状态迁移', trigger: '如 open→handed_over、closed→assigned', action: '按状态机合法边重试；非法迁移不写盘' },
  { code: 'writeback_failed', meaning: '回写失败（不静默丢弃）', trigger: '写重试耗尽或回执核对不符', action: '进 writeback_failed 清单，核对后重放' },
];

export function findCode(code: string): CodeEntry | undefined {
  if (code.startsWith('ILLEGAL_TRANSITION')) {
    return ERROR_CODES.find((e) => e.code === 'ILLEGAL_TRANSITION');
  }
  if (code.startsWith('HTTP_')) {
    return ERROR_CODES.find((e) => e.code === code) ?? ERROR_CODES.find((e) => e.code === 'HTTP_4XX');
  }
  return ERROR_CODES.find((e) => e.code === code);
}

/** 所有已登记的错误码（供孤儿码检查）。 */
export function allCodes(): Set<string> {
  return new Set(ERROR_CODES.map((e) => e.code));
}
