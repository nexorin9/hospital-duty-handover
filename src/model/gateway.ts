/**
 * ModelGateway（task 7）：OpenAI-compatible chat_completions 单协议，
 * 不 import 厂商 SDK。base_url / api_key / model / timeout 全读环境变量。
 *
 * 五类错误码：HTTP_TIMEOUT / HTTP_4XX / HTTP_5XX / SCHEMA_INVALID / MODEL_UNREACHABLE。
 * 每次调用不管成败都落一条审计（9 字段，不含原文）。
 * 业务层拿到的是「结构化判定 + degraded 标记」，模型不可达时不抛异常打断业务。
 */
import { modelConfig, type ModelConfig } from '../config.ts';
import { AuditLog, type ModelCallAudit } from './audit.ts';
import {
  ModelVerdictSchema, VERDICT_JSON_SCHEMA, PROMPT_VERSION, systemPrompt,
  type ModelVerdict,
} from './schema.ts';
import { degradeVerdict, type DegradeResult } from './degrade.ts';

export type ModelErrorCode =
  | 'HTTP_TIMEOUT'
  | 'HTTP_4XX'
  | 'HTTP_5XX'
  | 'SCHEMA_INVALID'
  | 'MODEL_UNREACHABLE';

export class ModelGatewayError extends Error {
  readonly code: ModelErrorCode;
  readonly httpStatus: number;
  constructor(code: ModelErrorCode, message: string, httpStatus = 0) {
    super(message);
    this.name = 'ModelGatewayError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface ClassifyCall {
  requestId: string;
  rawText: string;
  /** 制度条款清单（原句来自依据表） */
  ruleCatalog: { rule_id: string; clause: string; quote: string }[];
  /** 规则基线兜底候选（供降级用） */
  fallback: {
    category: ModelVerdict['category'];
    urgency: ModelVerdict['urgency'];
    deptHint: string | null;
    basisRefs: ModelVerdict['basis_refs'];
    negativeSignals?: string[];
  };
}

export interface GatewayResult {
  verdict: ModelVerdict;
  degraded: boolean;
  errorCode: ModelErrorCode | null;
  latencyMs: number;
}

type Fetcher = (url: string, init: RequestInit) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
  json(): Promise<unknown>;
}>;

export interface ModelGatewayOptions {
  config?: ModelConfig;
  auditLog: AuditLog;
  /** 注入 fetcher 做协议兼容测试（替身只在 tests/） */
  fetcher?: Fetcher;
}

export class ModelGateway {
  private readonly config: ModelConfig;
  private readonly audit: AuditLog;
  private readonly fetcher: Fetcher;

  constructor(options: ModelGatewayOptions) {
    // 缺环境变量时 config() 抛错并列出缺失项（启动即报错）
    this.config = options.config ?? modelConfig();
    this.audit = options.auditLog;
    this.fetcher = options.fetcher ?? ((url, init) =>
      fetch(url, { ...init, signal: AbortSignal.timeout(this.config.timeoutMs) })
        .then((r) => r as unknown as Awaited<ReturnType<Fetcher>>));
  }

  /** 判定一条请求；模型不可达返回降级结果（degraded=true），不抛异常给业务层。 */
  async classify(call: ClassifyCall): Promise<GatewayResult> {
    const started = Date.now();
    let httpStatus = 0;
    let errorCode: ModelErrorCode | null = null;
    let tokensIn = 0;
    let tokensOut = 0;

    try {
      const body = {
        model: this.config.model,
        messages: [
          { role: 'system', content: systemPrompt(call.ruleCatalog) },
          { role: 'user', content: call.rawText },
        ],
        response_format: { type: 'json_schema', json_schema: { name: 'duty_verdict', strict: true, schema: VERDICT_JSON_SCHEMA } },
        temperature: 0,
      };
      const res = await this.fetcher(`${this.config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.config.apiKey}`,
        },
        body: JSON.stringify(body),
      });
      httpStatus = res.status;
      if (!res.ok) {
        if (res.status >= 500) throw new ModelGatewayError('HTTP_5XX', `模型端点 5xx（${res.status}）`, res.status);
        throw new ModelGatewayError('HTTP_4XX', `模型端点 4xx（${res.status}）`, res.status);
      }
      const payload = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      tokensIn = payload.usage?.prompt_tokens ?? 0;
      tokensOut = payload.usage?.completion_tokens ?? 0;
      const content = payload.choices?.[0]?.message?.content;
      if (!content) throw new ModelGatewayError('SCHEMA_INVALID', '模型响应无 content');
      let parsed: unknown;
      try {
        parsed = JSON.parse(content);
      } catch {
        throw new ModelGatewayError('SCHEMA_INVALID', '模型响应不是合法 JSON');
      }
      const check = ModelVerdictSchema.safeParse(parsed);
      if (!check.success) {
        throw new ModelGatewayError(
          'SCHEMA_INVALID',
          `模型响应不符契约：${check.error.issues.map((i) => i.path.join('.')).join(', ')}`,
          res.status,
        );
      }
      const latency = Date.now() - started;
      this.audit.append({
        request_id: call.requestId, model: this.config.model, prompt_version: PROMPT_VERSION,
        latency_ms: latency, tokens_in: tokensIn, tokens_out: tokensOut,
        http_status: httpStatus, error_code: null, degraded: false,
      });
      return { verdict: check.data, degraded: false, errorCode: null, latencyMs: latency };
    } catch (err) {
      const code = this.classifyError(err);
      errorCode = code;
      const latency = Date.now() - started;
      this.audit.append({
        request_id: call.requestId, model: this.config.model, prompt_version: PROMPT_VERSION,
        latency_ms: latency, tokens_in: tokensIn, tokens_out: tokensOut,
        http_status: httpStatus, error_code: code, degraded: true,
      });
      // SCHEMA_INVALID 也降级：结构化契约失败不得解析自由文本
      const degraded = degradeVerdict({
        category: call.fallback.category, urgency: call.fallback.urgency,
        deptHint: call.fallback.deptHint, basisRefs: call.fallback.basisRefs,
        negativeSignals: call.fallback.negativeSignals,
      });
      return { verdict: degraded.verdict, degraded: true, errorCode: code, latencyMs: latency };
    }
  }

  private classifyError(err: unknown): ModelErrorCode {
    if (err instanceof ModelGatewayError) return err.code;
    const message = (err as Error)?.message ?? String(err);
    if (/timeout|abort/i.test(message)) return 'HTTP_TIMEOUT';
    if (/ENOTFOUND|ECONNREFUSED|fetch failed|network/i.test(message)) return 'MODEL_UNREACHABLE';
    return 'MODEL_UNREACHABLE';
  }
}
