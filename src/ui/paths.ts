/**
 * 包内路径解析：设计令牌目录与产物目录都相对包根定位，
 * 避免依赖调用方当前工作目录（跑批脚本从任意目录调用都要能跑）。
 */

import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 包根（hospital-duty-handover/） */
export const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** 设计令牌目录：CSS 与 JSON 两份令牌都在这里 */
export const DESIGN_DIR = join(PACKAGE_ROOT, 'design-system', 'default');

/** CSS 令牌（浅色档 = 报告页/打印，深色档 = 终端会话） */
export const TOKENS_CSS = join(DESIGN_DIR, 'tokens.css');

/** 报告页样式表：只引用 tokens.css 里的变量 */
export const REPORT_CSS = join(DESIGN_DIR, 'report.css');

/** 令牌 JSON 真源（终端侧 ANSI 转义序列由此构造） */
export const TOKENS_JSON = join(DESIGN_DIR, 'tokens.json');

/** 规则依据表 */
export const RULES_DIR = join(PACKAGE_ROOT, 'rules');
