/**
 * 配置装载：所有凭据与端点只从环境变量读，代码内无硬编码密钥。
 * 缺变量时按用途分组报错并列出缺哪个（model 网关与 DB/HIS/OA 分别校验）。
 */
import { existsSync, readFileSync } from 'node:fs';

export interface ModelConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
}

export interface IntegrationConfig {
  hisBaseUrl: string;
  hisApiToken: string;
  oaBaseUrl: string;
  oaApiToken: string;
  hisPgDsn: string;
}

/** 读 .env 文件（极简 KEY=VALUE），不覆盖已存在的进程环境变量。 */
export function loadDotEnv(path: string): void {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function readPositiveInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export function missingEnv(keys: string[]): string[] {
  return keys.filter((k) => {
    const v = process.env[k];
    return v === undefined || v.trim() === '';
  });
}

/** 模型网关配置；缺任一必需变量即抛错并列出缺失项。 */
export function modelConfig(): ModelConfig {
  const required = ['MODEL_BASE_URL', 'MODEL_API_KEY', 'MODEL_NAME'];
  const missing = missingEnv(required);
  if (missing.length > 0) {
    throw new Error(`模型网关缺少环境变量：${missing.join(', ')}（请在 .env 配置后重试）`);
  }
  return {
    baseUrl: process.env.MODEL_BASE_URL!.replace(/\/+$/, ''),
    apiKey: process.env.MODEL_API_KEY!,
    model: process.env.MODEL_NAME!,
    timeoutMs: readPositiveInt(process.env.MODEL_TIMEOUT_MS, 20_000),
  };
}

/** 集成面配置（HIS/OA/DB）；缺项不在这里抛，交给各适配器按形态分别报错。 */
export function integrationConfig(): IntegrationConfig {
  return {
    hisBaseUrl: (process.env.HIS_BASE_URL ?? '').replace(/\/+$/, ''),
    hisApiToken: process.env.HIS_API_TOKEN ?? '',
    oaBaseUrl: (process.env.OA_BASE_URL ?? '').replace(/\/+$/, ''),
    oaApiToken: process.env.OA_API_TOKEN ?? '',
    hisPgDsn: process.env.HIS_PG_DSN ?? '',
  };
}
