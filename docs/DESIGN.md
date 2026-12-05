# 设计系统 · 总值班受理交接系统

> 交付形态是**批处理 CLI + 导出包**，没有常驻界面与 Web 面板。
> 因此"界面"只有两个载体：**终端会话**（交班前 30 分钟看的那块屏幕）与
> **导出报告页**（`package.html` / `.xlsx`，打印后逐条勾、双方签字）。
> 硬约束：`uis/UI_BASELINE.md`；令牌真源：`design-system/default/tokens.json`。

---

## 一、令牌真源与分层

| 文件 | 角色 | 谁读它 |
|------|------|--------|
| `design-system/default/tokens.json` | **唯一真源**：颜色 / 字号 / 间距 / 圆角 / 阴影 / 动效 | 校验脚本、终端 ANSI 构造 |
| `design-system/default/tokens.css` | CSS 变量层，浅色档 + 深色档 | 报告页、终端回放页 |
| `design-system/default/report.css` | 页面样式，只引用 `var(--…)` | 报告页 |
| `src/ui/tokens.ts` | 终端语义位常量（运行时读 JSON 构造 ANSI） | 终端渲染器 |

**三步改色流程**（任一步漏了都会在构建时被挡住）：

1. 改 `tokens.json`；
2. 同步改 `tokens.css` 对应变量；
3. 跑 `npm run tokens:check` —— 逐项比对 JSON 与 CSS，不一致即非零退出并打印差在哪。

终端侧**不在代码里写色值**：`src/ui/tokens.ts` 启动时读 JSON 的深色档，
构造 24 位 ANSI 转义序列（`ESC[38;2;R;G;Bm`）。因此终端与报告页的语义色天然同源，
不会出现"终端标红、打印件标橙"这种肉眼难查的漂移。

---

## 二、两档语义（浅色 = 报告页/打印，深色 = 终端会话）

两个载体底色相反，但**语义角色一一对应**，只是取值不同 —— 与基线
「深色模式必须走独立令牌」一致，不做简单反相。

| 语义角色 | 含义 | 浅色档（报告页 / 打印） | 深色档（终端会话） |
|----------|------|------------------------|--------------------|
| `surface` | 页面背景 | `#F7F8F8` | `#0F1115` |
| `surface-raised` | 卡片 / 表格底 | `#FFFFFF` | `#171A21` |
| `surface-header` | 表头底 | `#F3F5F7` | `#12151B` |
| `border` | 分隔线（1px） | `#E4E7EB` | `#2A2F37` |
| `text` | 正文 | `#1A1F24` | `#E6E6E6` |
| `text-muted` | 说明 / 时间 / 来源 | `#5B6670` | `#9AA4B0` |
| `text-placeholder` | 占位 / 禁用 | `#98A2AC` | `#6B7580` |
| `accent` | **主色**（唯一强调色） | `#0B5563` | `#6BA7FF` |
| `accent-hover` | 主色悬停 | `#094A56` | `#8FBEFF` |
| `accent-soft` | 强调浅底 / 行悬停 | `#E3EFF1` | `#16263A` |
| `danger` | 超时限 / 必须处理 | `#B42318` | `#E5484D` |
| `danger-soft` | 危险浅底 | `#FCEEEC` | `#3A1D1D` |
| `warning` | 待确认 / 临界 | `#B54708` | `#F5A623` |
| `warning-soft` | 警告浅底 | `#FDF3E7` | `#3A2E14` |
| `success` | 已闭环 / 通过 | `#067647` | `#3E9B4F` |
| `success-soft` | 成功浅底 | `#E7F5EF` | `#16301F` |
| `info` | 提示 / 依据出处 | `#175CD3` | `#6BA7FF` |
| `info-soft` | 信息浅底 | `#EAF1FD` | `#16263A` |
| `focus-ring` | 焦点环 | `#0B5563` | `#6BA7FF` |

**终端 ANSI 与 CSS 同色值对照**：终端用深色档，浅色档是同一语义在白底上的取值。
下表左列是终端里实际下发的转义序列，右列是 CSS 变量 —— 同一语义、同一个角色。

| 语义 | 终端 ANSI（24 位色） | CSS 变量（深色档） |
|------|----------------------|-------------------|
| 正文 | `ESC[38;2;230;230;230m` | `--color-text` |
| 次要文字 | `ESC[38;2;154;164;176m` | `--color-text-muted` |
| 强调 / 依据高亮 | `ESC[38;2;107;167;255m` | `--color-accent` / `--color-info` |
| 危险 / 已超时限 | `ESC[38;2;229;72;77m` | `--color-danger` |
| 警告 / 待人工 | `ESC[38;2;245;166;35m` | `--color-warning` |
| 成功 / 已闭环 | `ESC[38;2;62;155;79m` | `--color-success` |
| 表面 / 卡片底 | `ESC[48;2;15;17;21m` | `--color-surface` |

**主色为什么从生成器草案的 `#1F6FEB` 改成 `#0B5563`**：生成器草案是通用 SaaS 蓝，
饱和度偏高、体量大面积铺开时发闷。基线第四节要求主色取机构识别色（多数医院是深青或深蓝），
故改为深青 `#0B5563`：正文对比 8.4:1，白字按钮对比同样达标。

**颜色不单独承载含义**（WCAG 1.4.1）：每个状态同时带**文字标签** ——
`已派单` / `待人工` / `已超时限` / `已移交`，色盲用户与黑白打印件都能读。

---

## 三、字号、间距、圆角、阴影

### 字号阶梯（基线 11/12/13/14/16/20/26/32，Web 端换算 rem）

| 令牌 | 值 | 用途 |
|------|----|------|
| `--text-2xs` | 0.6875rem | 单位、轴标签 |
| `--text-xs` | 0.75rem | 表头、标签、说明 |
| `--text-sm` | 0.8125rem | 表格正文、紧凑列表 |
| `--text-base` | 0.875rem | 正文、表单、按钮 |
| `--text-lg` | 1rem | 区块标题 |
| `--text-xl` | 1.25rem | 页面内小节标题 |
| `--text-2xl` | 1.625rem | 页面主标题 |
| `--text-3xl` | 2rem | 主角数字 |

行高：`--lh-tight` 1.25（标题）/ `--lh-body` 1.5（正文）/ `--lh-table` 1.35（表格）/
`--lh-number` 1.1（数字卡）。字重只用 400 / 500 / 600。
**数字列一律 `tabular-nums`**（`.num` 类）——已耗时、计数、页码不跳字。

### 间距（4 基数、8 主格）

`--space-1` 4px / `--space-2` 8px / `--space-3` 12px / `--space-4` 16px /
`--space-5` 20px / `--space-6` 24px / `--space-8` 32px / `--space-10` 40px。

### 圆角与阴影（三级）

圆角：`--radius-sm` 4px / `--radius-md` 6px（按钮）/ `--radius-lg` 8px（卡片）/
`--radius-xl` 12px（浮层、模态）/ `--radius-pill` 999px（状态标记）。
阴影：`--shadow-card`（卡片）/ `--shadow-overlay`（浮层）/ `--shadow-modal`（模态），
深色档另算一套（深底上浅阴影会显脏）。

---

## 四、报告页版式规范

- **一页一个主角**：页面顶部是「未闭环且已超时限」的主角区（`--color-danger-soft` 底 +
  危险色数字），其余区块是支撑。一屏内不出现第二个同权重的动作按钮。
- **版心**：`max-width: var(--content-max)` 1280px 居中，左右留白 `--space-6`。
- **表格**：表头 `position: sticky`（高 `--row-head` 40px，底 `--color-surface-header`），
  数据行高 `--row-h` 36px，行悬停 `--color-accent-soft`，数值列右对齐 + 等宽数字，
  长文本截断（`.truncate`）并保留 `title`。
- **签字栏**：《跨班移交清单》末尾两列 —— 交班签字 / 接班签字，
  打印后由两栏分别手签（制度要求双方签字，缺签不得推进状态）。
- **依据出处**：每条结论后面挂 `.basis`（等宽小字 + `--color-info`），
  下方 `.basis__quote` 是可展开的条款原句 —— 交班人不用离开屏幕去翻制度。
- **两档响应式**：≥768px 正常排版；<768px 页头改单列、表格包在 `.ledger-wrap` 里横向滚动，
  关键表格不塌成不可读的窄列。

---

## 五、七态清单

| 状态 | 实现位置 | 表现 |
|------|----------|------|
| 默认 | `.ledger td` / `.state__action` | 卡片白底 + 1px 分隔线；按钮主色底 |
| 悬停 | `.ledger tbody tr:hover` / `.state__action:hover` | 行浅强调底；按钮转 `--color-accent-hover` |
| 按下 | `.state__action:active` | `translateY(1px)` + 阴影收紧（基线：最低成本的"按下去有反应"） |
| 焦点可见 | `:focus-visible` | `outline: 2px solid var(--color-focus-ring); outline-offset: 2px` |
| 禁用 | `.state__action:disabled` | 底色转 `--color-text-placeholder`，`cursor: not-allowed` |
| 加载 | `.state--loading` + `.skeleton__row` | 三行骨架呼吸（透明度 0.35↔0.7），正文给预计耗时 |
| 空 | `.state--empty` | 「本班次没有登记到值班请求」+ 下一步动作（确认投递目录 / OA 是否为空） |
| 错 | `.state--error` | 错误码 + 影响范围 + 处置建议（重跑命令），不吞错 |

焦点态**禁止**用 `outline: none` 了事；表格行另有一条 `tr:focus-visible`（负向偏移，
避免被表格边框裁掉）。

---

## 六、动效：四档时长，只用三处

| 令牌 | 时长 | 用在哪 |
|------|------|--------|
| `--dur-1` | 120ms | 按钮悬停 / 按下 |
| `--dur-2` | 180ms | 依据原文折叠区展开（`transform` + `opacity`） |
| `--dur-3` | 240ms | 面板 / 抽屉 / 弹窗进出 |
| `--dur-4` | 320ms | 区块 / 页签切换、路由式视图过渡 |

缓动：入场 `--ease-enter`、出场 `--ease-exit`、位移 `--ease-move`。
位移幅度不超过 24px；**只动 `transform` 与 `opacity`**，不动 `width/height/top/left`。

**降级**：`@media (prefers-reduced-motion: reduce)` 把所有动画与过渡时长归零，
骨架行改为静态半透明；终端与 `.xlsx` / Markdown 侧**零动效**（公文要的是可打印与可 diff）。

---

## 七、打印规范

`@media print` 只保留**签字栏、表格与页眉**：隐藏交互控件（`.state__action`、`.no-print`），
表格边框转深色、字号落到 `--text-xs`，行与主角区 `break-inside: avoid`（一条不跨页断开）。

---

## 八、图标

图标走 **Lucide 线性图标**（随包内嵌 SVG，不联网、不引 CDN），登记在
`src/ui/tokens.ts` 的 `ICONS` 表：图标名 + 文字标签 + 尺寸（14 / 16 / 20）。

| 名称 | Lucide | 文字标签 |
|------|--------|----------|
| `assigned` | `circle-check` | 已派单 |
| `pendingHuman` | `circle-alert` | 待人工 |
| `overdue` | `triangle-alert` | 已超时限 |
| `handedOver` | `arrow-left-right` | 已移交 |
| `basis` | `scroll-text` | 依据出处 |
| `ledger` | `table-2` | 移交清单 |
| `print` | `printer` | 打印 |

**终端侧不使用任何图标字符**（只用文字标签 + 语义色），**emoji 一律不得充当图标** ——
这是"像 demo"的最强信号，体检脚本按正则扫。

---

## 九、体检

```bash
python3 cf_ui_ref.py --audit .      # UI 体检：error 必须清零
npm run tokens:check                 # 令牌与 JSON 逐项比对
npm test -- ui-tokens                # 令牌层单测
```

基线验收清单对照：令牌文件存在 ✓；源码无裸色值 ✓（`report.css` 与 `tokens.css` 之外零命中）；
无 emoji 充当图标 ✓；可交互元素有焦点可见样式 ✓；有 `prefers-reduced-motion` 降级块 ✓；
表格数值列 `tabular-nums` ✓；截图证据由截图采集任务统一落盘 `docs/screenshots/`。
