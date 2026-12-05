# 总值班受理交接系统

> 交班前跑一条命令，把本班登记的值班事项归一成一条条带责任人、已耗时和**制度条款原句**的移交清单，双方逐条签字后回写值班记录——第二天仍能逐条回查。

医院总值班交班这件事，现状是「两人对着念、事后补记」：纸质值班本上十几条登记，凭印象指派责任人，未闭环的事项口头带一句「急诊那个还挂着」，人走了，事就没了。

本系统管的是**受理与交班**这一段：把纸质值班本转录件、科室群导出、OA 登记三路来料归一成同一张值班事项表，按制度条款判定类别与时限，产出可打印上会的《跨班移交清单》（含双方签字栏）与《未首响清单》《待人工清单》，并把签字结果回写值班记录。急会诊仍走电话，急危重条目在清单里置顶标绿通。

## 适用场景 / 目标岗位

| 岗位 | 什么时候用 | 得到什么 |
|------|------------|----------|
| 医院总值班（主办） | 每班交班前 30 分钟跑一次批处理 | 《跨班移交清单》《未首响清单》《待人工清单》三份可打印清单 + 本班运行摘要 |
| 医疗总值班 / 护理总值班 | 交班会上逐条复核签认 | 每条含责任人、已耗时、依据条款原句、下一班动作、双方签字栏 |
| 接班人（下一班当班） | 接班时逐条接手 | 上一班签完字的移交清单，按清单接手，不靠口头 |
| 各科室值班员 | 班中随时登记电话 / 科室群留言 / 纸质值班本 | 把登记投进投递目录，一条命令就能进清单 |
| 信息科（运维） | 首次部署与对接 | 三种取数形态的接口规范、凭据位与失败处置说明 |

## 能力要点

- **一次交班从 30 分钟压到 8 分钟**：批量归一 + 批量派单 + 批量签认，交班会上只念「未闭环且超时限」的那几条。
- **每条事项都挂着条款原句**：判定不是「模型说是就是」，而是「按《医疗质量安全核心制度要点》三(2)-2，急会诊 10 分钟内到位」，原句就在清单里，不用离开屏幕去翻制度。
- **脏数据不静默吞掉**：缺列、时间倒挂、GBK/GB18030 混编的行逐条计数并给可读原因，跳过哪一行、为什么跳过，写在运行摘要里。
- **交完班还能回查**：每条未闭环事项带责任人、已耗时、依据、签字时刻，交接班第二天能逐条点回行。
- **口径一致**：文件投递、只读视图、OA 接口三路来料归一成同一张表，逐字段相等，不会出现「Excel 一套、HIS 一套」。

## 快速开始

### 依赖

- Node.js ≥ 20.6（原生运行 TypeScript，无需额外编译步骤）
- npm ≥ 10
- 院内离线部署：无需外网、无需数据库即可跑文件投递形态

### 安装

```bash
git clone <本仓库地址> hospital-duty-handover
cd hospital-duty-handover
npm install
```

### 配置

当前形态（文件投递 + 制度判定 + 导出清单）**不需要任何凭据**，开箱即用。接入院内系统时按下表配置环境变量（全部只从环境变量读，代码里不硬编码）：

| 配置项 | 默认值 | 说明 |
|--------|--------|------|
| `HIS_BASE_URL` | 无 | HIS 值班域地址，出站写请求的基址（未配置则回写仅出计划，不发请求） |
| `HIS_API_TOKEN` | 无 | HIS 出站写 Bearer 凭据 |
| `OA_BASE_URL` | 无 | OA 值班登记读接口地址 |
| `OA_API_TOKEN` | 无 | OA 读接口 Bearer 凭据 |
| `HIS_PG_DSN` | 无 | 院内值班表只读视图 DSN（缺则按 DB_UNREACHABLE 降级） |
| `MODEL_BASE_URL` / `MODEL_API_KEY` / `MODEL_NAME` / `MODEL_TIMEOUT_MS` | 无 | OpenAI-compatible 模型端点；缺则全批降级为规则基线候选，状态停 open |
| `LOCAL_ORG` / `WRITEBACK_*` | 见 `.env.example` | 本机构标识与回写确认开关；完整清单见 `.env.example` |

### 构建与验证

```bash
npm install          # 装依赖
npm test             # 跑测试（94 条用例：取数 / 归一 / 三路 conformance / 模型判定 / 派单 / SLA / 移交 / 回写 / 导出）
npm run typecheck    # 类型检查（strict + erasableSyntaxOnly）
npm run verify       # 一键验证：主路径 + 测试 + 依据表 + 导出包 10 个关键文件齐全
sh scripts/verify.sh # 或：安装 → 主路径 → 测试 → 导出包全链（可重复）
```

### 主命令速查

```bash
# 跑一个班次：读投递目录 → 出清单 + 终端摘要
npm run duty:handover -- --inbox inbox/2026-11-18-夜 --out out/2026-11-18-夜

# 重新生成「真实形态」样例登记表（含脏行与 GB18030 行）
node scripts/make-sample.ts

# 验证依据表里的条款号与原句（10/10 命中，0 条虚构条款）
npm run basis:validate

# 制度条款逐条回放（R-P1-01…R-P1-10 → reports/rules-replay.md）
npm run rules:replay

# 金标准对拍、压力验证与 benchmark（三个数 / 三类错态 / 两项指标）
npm run gold:eval
npm run stress
npm run bench

# 生成器：重跑压力集（1000 条）与三路样例（37 条）
npm run gen:corpus
```

## 命令 / API / 配置说明

### 关键配置项

| 配置项 | 默认值 | 说明 |
|--------|--------|------|
| `rules/basis.yaml` | 仓库内置 | 制度依据表：规则号、来源文件、文号、条款号、条款原句、判定算子、时限阈值 |
| `inbox/<日期>-<班次>/requests.csv` | 无 | 值班登记投递目录；班次代号支持 `日` / `小夜` / `夜` |
| `--inbox` | 必填 | 班次投递目录（目录名决定班次窗口与请求号前缀） |
| `--out` | `out/<班次目录名>` | 产物目录：清单 CSV + 运行摘要 |

### CLI 子命令 / 接口端点

| 命令或路径 | 用途 | 关键参数 |
|------------|------|----------|
| `node src/cli.ts handover` | 跑一个班次：归一 → 判定 → 出清单 + 全套导出包 | `--inbox <目录>`、`--out <目录>` |
| `node src/cli.ts help` | 打印用法 | 无 |
| `GET {oa_base_url}/api/v1/duty-requests?shift=` | 读 OA 值班登记 | `Authorization: Bearer $OA_API_TOKEN`；缺 OA 配置走文件投递形态 |
| `POST {his_base_url}/api/v1/duty-requests` | 回写值班请求登记 | `Authorization: Bearer $HIS_API_TOKEN`、`Idempotency-Key: sha256(request_no\|channel\|raised_at)`；默认 dry-run |
| `POST {his_base_url}/api/v1/duty-handovers` | 回写跨班移交与双签留痕 | 同上；body 含 `handover_from` / `handover_to` / `basis_refs[]` |
| `duty_roster_view`（只读视图） | 读院内值班表 | DSN 取 `$HIS_PG_DSN`，只读账号；不可达时按 `DB_UNREACHABLE` 降级 |

### 错误与降级

| 场景 | 表现 | 处理方式 |
|------|------|----------|
| 表头缺必需列 | `COLUMN_MISSING`，并打印实际表头 | 补齐列名后重跑；不猜列 |
| 整行两种编码都不认 | `ENC_UNKNOWN`，给出候选编码（UTF-8 / GBK / GB18030） | 按候选编码重新导出后重投 |
| 混编文件（UTF-8 + GB18030） | 逐行判定编码，GB18030 行按 GB18030 解码并保留 | 无需人工处理；转码行号写进运行摘要 |
| 某行字段数不足 | 该行跳过并计数，报 `ROW_FIELD_MISSING` | 运行摘要「跳过行清单」逐条给行号与原因 |
| 登记时刻与原文事件时刻倒挂 | 该行跳过并计数，报 `TIME_REVERSED` | 核对纸质值班本后重录 |
| 登记时刻不在本班次窗口内 | 该行跳过并计数，报 `TIME_OUT_OF_WINDOW` | 核对是否混入上一班记录 |
| 原文超长（> 500 字） | 该行跳过并计数，报 `OVERLONG_TEXT` | 疑为导出串行或粘贴事故，需人工重录 |
| 关键字段为空 | 该行跳过并计数，报 `EMPTY_KEY_FIELD` | 补齐登记要素后重投 |
| 缺请求科室 | 条目保留但标 `needs_human` | **不猜科室**，由总值班在签认时补 |
| 模型不可达 | 条目停在 `open`，导出包标 `degraded` | 降级路径：原文 + 规则兜底候选 + 命中条款，全批 `needs_human=true`，绝不自动派单 |
| DB 不可达 / 权限不足 / 缺列 | `DB_UNREACHABLE` / `DB_PERMISSION_DENIED` / `DB_COLUMN_MISSING` | 只读值班表形态标失败；文件投递部分照常出单，业务状态不误推进 |
| OA 接口 404 / 5xx / 超时 | `HTTP_404` / `HTTP_5XX` / `HTTP_TIMEOUT` | 5xx 退避不超过 2 次；部分成功按条归一，缺字段的行计数不静默 |
| 写回超时 / 5xx | 进 `writeback_failed.json`，带错误码、重试次数与幂等键 | 同一幂等键再探一次；5xx 退避 ≤2；失败不静默丢弃，状态不推进 |
| 回执三字段不符 | 该条进 `writeback_failed` | 核对请求号 / 状态 / 签认时间，不符不判成功 |

### 对接现有系统

- **读**：院内值班表走只读视图 `duty_roster_view`（PostgreSQL 只读账号，DSN 取 `$his_pg_dsn`）；OA 值班登记走 `GET {oa_base_url}/api/v1/duty-requests?shift=`（Bearer `$oa_api_token`）。
- **写**：`POST {his_base_url}/api/v1/duty-requests` 与 `POST {his_base_url}/api/v1/duty-handovers`，头带 `Authorization: Bearer $his_api_token` 与 `Idempotency-Key: sha256(request_no|channel|raised_at)`；body 字段规范为 `request_no / duty_group / requester_dept / category / urgency / text / raised_at / assignee / status / handover_from / handover_to / basis_refs[]`。
- **默认 dry-run**：不带 `--confirm-writeback` 只生成回写计划文件，不发真实请求。
- **替身只出现在测试层**：仓库内的样例登记表是脱敏合成数据，接口替身只在 `tests/` 里，不作为最终对接方式。
- 凭据一律从环境变量读，仓库内不出现任何密钥。

## 典型场景

### 场景 1：夜班交班前，总值班跑一次批处理

1. 各科室值班员把电话、科室群留言、纸质值班本登记投进 `inbox/2026-11-18-夜/requests.csv`。
2. 总值班在班次目录跑一条命令。
3. 终端先给总量与异常数，再滚出判定表；产物目录落下《跨班移交清单》与运行摘要。

```bash
npm run duty:handover -- --inbox inbox/2026-11-18-夜 --out out/2026-11-18-夜
# 读入 15 条 · 有效 13 条 · 异常 3 条（跳过 2 · 转码保留 1 行 16）
# 产物：out/2026-11-18-夜/handover.csv、out/2026-11-18-夜/handover-summary.txt
```

### 场景 2：交班会上逐条签认

1. 打印《跨班移交清单》，每条带责任人、已耗时、依据条款原句、下一班动作与双方签字栏。
2. 交班人签一栏、接班人签一栏；缺任一签字则该条不得置为「已交班」。
3. 签认结果回写值班记录，带幂等键，重投不产生第二条。

```bash
# 场景 2 的签认通过移交链留痕：交/接双方签字写入 state.json 与移交链，
# 缺任一方停在 assigned，同一人既交又接被拒（ambiguous_signature）。
# 回写默认 dry-run，先出计划再看回执：
node src/cli.ts handover --inbox inbox/2026-11-18-夜 --out out/2026-11-18-夜
cat out/2026-11-18-夜/writeback-plan.json          # 计划里的每条带 Idempotency-Key
# 需要真实出站时，配置 HIS_BASE_URL / HIS_API_TOKEN 后显式开启确认开关。
```

### 场景 3：某条登记没进清单，要查原因

1. 打开运行摘要的「跳过行清单」，每条异常都带行号与错误码。
2. 缺列的行按实际表头补齐后重投；时间倒挂的行回核对纸质值班本。
3. 重跑同一命令，幂等键保证已归一的条目不会重复出现。

```bash
cat out/2026-11-18-夜/handover-summary.txt
# 跳过行清单（不计入门单，逐条给原因）
#   第 14 行  ROW_FIELD_MISSING  该行只有 4 个字段，表头 5 个（缺 1 列）
#   第 15 行  TIME_REVERSED  原文所述事件时刻 05:30 晚于登记时刻 2026-11-19T04:50:00+08:00，登记时间倒挂
```

## 输出样例

### 跨班移交清单（CSV）

`out/2026-11-18-夜/handover.csv` 的一行（脱敏样例）：

```csv
请求号,登记时间,来源,提出科室,请求科室,事项类别,紧急度,依据规则,依据条款,依据原句,状态,幂等键,来源引用,取数形态,标记
DR-20261118-夜-002,2026-11-18T20:35:00+08:00,phone,心内科,心内科,会诊,急,R-P1-09,三(2)-2,按病情紧急程度，会诊分为急会诊和普通会诊。机构内急会诊应当在会诊请求发出后10分钟内到位，普通会诊应当在会诊发出后24小时内完成。,open,0beb0f5023668fe06a048152eb6d5dff85497a8011132b9906b3c27787f4499b,inbox/2026-11-18-夜/requests.csv#L2,file,
```

列的完整口径见「命令 / API / 配置说明 → CLI 子命令 / 接口端点」。完整导出包含三份 `.xlsx` 清单（跨班移交清单 / 未首响清单 / 待人工清单）、`package.html` 报告页、`run-summary.md` 与回写计划，逐条带依据条款与签字栏；各项口径见「验收与自检」。

### 终端运行摘要

```text
总值班受理交接 · 2026-11-18 夜班
班次窗口  2026-11-18T20:00:00+08:00 ~ 2026-11-19T08:00:00+08:00
数据来源  inbox/2026-11-18-夜/requests.csv（混编 UTF-8 + GB18030（第 16 行为 GB18030））

读入 15 条 · 有效 13 条 · 异常 3 条（跳过 2 · 转码保留 1 行 16）

制度依据命中
  R-P1-09 三(2)-2 急/普通会诊首响时限 — 6 条
  R-P1-10 七(2)-2 急危重绿色通道 — 1 条
```

完整终端画面见下方「实测证据」的终端截图。

## 概念 / 实测对照

### 视觉目标

`docs/concepts/visual-target.md` 是本产品的**视觉目标卡**：起始态（先给总量与异常数）、首个可用瞬间（每条判定挂着一行可展开的条款原句）、成形态（`out/<班次>/` 里的三份清单与运行摘要），以及配色、字体、信息层级与留白密度的具体取值。

本环境不具备图像生成能力，因此**只保留结构化视觉目标卡，不伪造概念图**。

### 实测证据

`docs/screenshots/` 存放**真实运行截图**：终端会话截取自 `npm run duty:handover` 的真实 stdout，xlsx 片段来自真实导出的《跨班移交清单》，报告页三档视口由导出的 `package.html` 用无头浏览器渲染。采集前已跑 `npm run gold:eval`（precision 0.919 / recall 0.971 / 拒判率 0.367，全部过门槛）与 `npm run verify` 全绿。脚本 `scripts/capture-screenshots.py` 可重跑复现。

终端主屏（满数据）：读入、判定表、依据原句、跳过行清单、产物列表一屏可见。

![终端主屏满数据](docs/screenshots/01-terminal-full.png)

终端空态：无有效登记时给下一步动作，不静默空白。

![终端空态](docs/screenshots/02-terminal-empty.png)

错态一，模型不可达：真实 `degradeVerdict` 输出，全批 `degraded`、`needs_human=true`、状态停 `open`。

![终端错态：模型不可达](docs/screenshots/03-terminal-error-model.png)

错态二，DB 不可达：真实 `loadRosterFromView` 抛出，文件投递照常出单、状态不误推进。

![终端错态：DB 不可达](docs/screenshots/04-terminal-error-db.png)

导出的《跨班移交清单.xlsx》片段：每行带依据条款、下一班动作与双方签字栏。

![xlsx 清单片段](docs/screenshots/05-xlsx-ledger.png)

报告页 `package.html` 三档视口（1440 / 1024 / 768），表格横向滚动不塌：

![报告页 1440](docs/screenshots/06-report-1440.png)

![报告页 1024](docs/screenshots/07-report-1024.png)

![报告页 768](docs/screenshots/08-report-768.png)

> **诚实标注**：视觉目标卡描述的是设计意图与终局形态，实测证据是当前真实运行画面。当前实测已覆盖「归一 → 判定 → 派单 → 移交 → 导出 .xlsx / 报告页 / 回写计划」全链，语义色令牌、三份 .xlsx、报告页与签字栏均已落地；但实测画面取自合成语料（固定种子 20261118 的 20 条 + 1000 条压力集），非院内真实值班登记，且模型 / DB / 写回的错态用注入的外部故障替身触发（凭据不在仓库内），与院内真实故障形态可能有差距。**不声称两者完全一致**，也不生成事后效果图来抹平差距。耗时与可回查率的实测口径见 `reports/benchmark.md`，压力与错态见 `reports/stress-run.md`。

## 架构与数据流

```
┌──────────────────────────┐
│ 三路来料（同一张值班事项表） │
│ ① inbox/<班次>/requests.csv │  文件投递：纸质值班本转录 + 科室群导出
│ ② duty_roster_view        │  只读视图：院内值班表（不可达时降级，文件路照常出单）
│ ③ GET {oa}/duty-requests  │  正式接口：OA 值班登记（5xx 退避 ≤2，部分成功逐条归一）
└────────────┬─────────────┘
             ▼
┌──────────────────────────┐
│ ingest 归一层              │  表头别名 → 结构归一 → 幂等键 sha256(no|ch|at)
│  脏行计数：缺列/倒挂/编码   │  混编文件逐行判定编码，GB18030 行保留
└────────────┬─────────────┘
             ▼
┌──────────────────────────┐
│ classify 判定 + 依据归并   │  规则基线（确定性）→ 模型候选 → 依据表绑定
│  rules/basis.yaml 唯一出处  │  依据只能来自依据表，越界条款一律拒绝
└────────────┬─────────────┘
             ▼
┌──────────────────────────┐
│ assign 派单 → sla 时限     │  在岗 ∩ 允许名单 ∩ 有容量 → 轮转；游标落 state.json
│  handover 跨班双签状态机   │  缺签硬阻断，移交链只增不改；急危重/床旁置顶
└────────────┬─────────────┘
             ▼
┌──────────────────────────┐
│ export 产物                │  跨班移交清单.csv / .xlsx、报告页、run-summary.md
│  writeback 出站回写         │  HIS 值班域两处写，带幂等键，默认 dry-run
└──────────────────────────┘
```

### 关键不变量

- **幂等键**：`sha256(request_no|channel|raised_at)` 三段式；同一请求重复投递只归一出一条，重跑同一班次清单逐字节一致。
- **脏行不静默**：缺列 / 倒挂 / 超长 / 空关键字段 / 编码不认，一律计数并写明行号与原因，跳过的行不混进清单，也不悄悄消失。
- **依据唯一出处**：条款号与原句只能来自 `rules/basis.yaml`；依据表里没有的条款不产出，代码里不另写条款文本。
- **不猜**：缺科室不猜科室，紧急度判不出就标「无法判定」，模型不可达就停在 `open`，绝不自动推进状态。
- **失败不误推进**：数据库不可达时，已取到的文件投递部分照常出单；写回超时进失败清单，不静默丢弃。

## 安全与合规边界

- 不落患者可识别明细：导出包只落请求号、科室、事项类型、依据条款；原始登记文本仅在内部结构与值班域回写字段内使用。
- 不输出诊断或治疗建议：判定只涉及事项类别、紧急度与制度条款归属。
- 模型不推进业务状态：模型只给候选，状态推进由规则与人工确认点负责；置信不足即拒判转人工。
- 出站写默认 dry-run：必须显式带确认开关才真正写 HIS，写失败进失败清单，不静默丢弃。

## 验收与自检

| 验收项 | 命令 | 期望结果 |
|--------|------|----------|
| 依赖安装 | `npm install` | 退出码 0，`node_modules/` 就位 |
| 测试全绿 | `npm test` | 94 条用例全过 |
| 类型检查 | `npm run typecheck` | 退出码 0（strict + erasableSyntaxOnly） |
| 令牌纪律 | `npm run tokens:check` | 无裸色值、无 emoji 当图标 |
| 依据表校验 | `npm run basis:validate` | 10/10 命中语料快照，0 条虚构条款 |
| 条款回放 | `npm run rules:replay` | 10/10 条规则回放，未覆盖 0、判定不符 0 → `reports/rules-replay.md` |
| 金标准对拍 | `npm run gold:eval` | precision 0.919 / recall 0.971 / 拒判率 0.367，全过门槛 |
| 压力与错态 | `npm run stress` | 千条耗时/内存/错误分布 + 三类错态 3/3 → `reports/stress-run.md` |
| benchmark | `npm run bench` | 交班 30→8 分钟、可回查率 0%→100% → `reports/benchmark.md` |
| 主路径可跑 | `npm run verify` | 输出「验证通过」，导出包 10 个关键文件齐全 |
| 全链可重复 | `sh scripts/verify.sh` | 安装 → 主路径 → 测试 → 导出包，可重复执行退出码 0 |
| 一条命令出清单 | `npm run duty:handover -- --inbox inbox/2026-11-18-夜 --out out/2026-11-18-夜` | 产出 handover.csv（≥1 行带条款锚点）+ 全套导出包 + 终端摘要（含脏行计数） |
| 脏行被计数 | 同上 | 终端摘要显示「读入 15 条 · 有效 13 条 · 异常 3 条」与逐条跳过原因 |
| 可复算 | 同上跑两次 | 两次 `handover.csv` 逐字节一致 |
| 样例可重生成 | `npm run gen:corpus` | 压力集 1000 条 + 三路样例 37 条，同参数字节一致 |
| UI 体检 | `python3 cf_ui_ref.py --audit hospital-duty-handover` | 0 error（截图齐备后 0 warn） |

## 项目结构

```
hospital-duty-handover/
├── src/
│   ├── cli.ts / pipeline.ts     # 命令行入口 + 完整流水线整合（ingest→classify→assign→…→export）
│   ├── config.ts                # 环境变量与凭据集中装载（model / HIS / OA / PG）
│   ├── time.ts / shifts.ts      # 东八区时间工具 + 班次窗口与目录名解析
│   ├── ingest/                  # 三路取数归一：csv-file / encoding / headers / normalize
│   │   ├── types.ts             # 内部主结构 DutyRequest / RosterSlot / HandoverEntry + zod 校验
│   │   ├── db-view.ts           # 只读数据库视图（DB_* 失败路径）
│   │   └── http-api.ts          # OA HTTP 读（错误码 + 5xx 退避 + 部分成功）
│   ├── rules/loader.ts          # 制度依据表装载（rules/basis.yaml → 条款号与原句）
│   ├── classify/                # baseline 规则基线 / basis 依据绑定 / engine 规则+模型合流
│   ├── model/                   # gateway 单协议 / schema 结构化契约 / audit 审计 / degrade 降级
│   ├── roster/                  # load / coverage / eligibility / capacity：值班表覆盖与派单资格
│   ├── assign/                  # engine 轮转 / idempotency 幂等锁 / confirm 确认 / reassign 改派
│   ├── sla/                     # thresholds 阈值（只取依据表） / escalate 未首响与绿通置顶
│   ├── handover/                # state-machine 八态 / signature 双签 / bedside 床旁 / entry 专册
│   ├── state/store.ts           # state.json 原子写、移交链只增不改、轮转游标
│   ├── writeback/               # client 真实出站 / recover 幂等恢复 / replay 重放核对
│   ├── export/                  # terminal / csv / xlsx 三份清单 / html 报告页 / summary 摘要
│   ├── errors/codes.ts          # 错误码字典（中文含义 + 触发条件 + 处置建议）
│   └── ui/                      # tokens 语义色 / paths 设计资产路径
├── rules/
│   ├── basis.yaml              # 制度依据表：R-P1-01…R-P1-10（条款号 + 原句 + 阈值）
│   ├── basis.snapshot.txt      # 语料原文快照，供 basis:validate 逐字比对
│   └── pending.json            # 制度未定义的细节，标「经验推断」进待确认清单
├── inbox/2026-11-18-夜/requests.csv   # 真实形态样例：15 行，含缺列 / 时间倒挂 / GB18030 三条异常行
├── scripts/
│   ├── verify.ts / verify.sh    # 可重复验证：主路径 + 测试 + 依据表 + 导出包 10 文件
│   ├── validate-basis.ts        # 依据表逐字校验（10/10 命中，0 虚构条款）
│   ├── rules-replay.ts          # 10 条规则逐条回放 → reports/rules-replay.md
│   ├── gold-eval.ts / gold-stats.ts  # 金标准对拍三个数 / 夹具统计与隔离校验
│   ├── gen-corpus.ts            # 语料合成：可重跑 + 断网降级 + 规模可配
│   ├── stress-run.ts            # 千条压力集 + 三类错态分离 → reports/stress-run.md
│   ├── bench.ts                 # benchmark 两项指标 → reports/benchmark.md
│   ├── check-tokens.ts          # 令牌纪律自检（无裸色值）
│   └── capture-screenshots.py   # 真实运行截图采集 → docs/screenshots/
├── tests/                       # 94 条用例：ingest / conformance / model / roster / assign /
│   ├── gold/                    # SLA / handover / writeback / export / slice（60 例人工标注金标准）
│   ├── stress/                  # 压力集 1000 条（seed 固定）
│   └── fixtures/                # 三路 conformance 样例 37 条
├── reports/                     # gold-matrix / rules-replay / stress-run / benchmark 等实测证据
├── docs/
│   ├── concepts/visual-target.md  # 视觉目标卡（三个状态 + 视觉语言 + 可达约束）
│   └── screenshots/            # 8 张真实运行截图（终端 / xlsx / 报告页三档视口）
├── design-system/default/      # tokens.css / tokens.json / report.css（语义色 + 三态 + 打印样式）
├── rules/ · qrcode.jpg · package.json · tsconfig.json · .env.example
└── README.md
```

## License

MIT

---

## 关注我们

欢迎扫码关注公众号，获取项目更新与交流加群：

![关注我们](qrcode.jpg)