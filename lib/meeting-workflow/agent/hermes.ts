import { readFileSync } from "node:fs"

/**
 * Hermes API server(Runs API) 클라이언트 — 서버 전용.
 * - 대상 URL은 서버 환경변수로만 정한다(브라우저가 고를 수 없음). loopback 또는 관리자가 명시한 URL만 허용.
 * - 인증 키는 파일(MEETING_WORKFLOW_HERMES_API_KEY_FILE) 또는 환경변수에서 읽고 응답/로그에 싣지 않는다.
 * - redirect를 따르지 않는다(SSRF 우회 방지).
 * 공식 문서: user-guide/features/api-server (POST /v1/runs, GET /v1/runs/{id}, POST /v1/runs/{id}/stop,
 *   GET /v1/capabilities, GET /health). Idempotency-Key는 24시간 durable.
 */

export type HermesConfig = {
  baseUrl: string
  apiKey: string
  timeoutSeconds: number
}

export class HermesConfigError extends Error {}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"])

/** 허용 URL 검사: http(s), 자격증명/경로/쿼리 없음, loopback 또는 관리자 allowlist에 정확히 일치. */
export function checkHermesUrl(raw: string, adminAllowlist: string[] = []): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new HermesConfigError("Hermes URL 형식 오류")
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new HermesConfigError("http(s)만 허용")
  if (url.username || url.password) throw new HermesConfigError("URL에 자격증명을 넣을 수 없습니다")
  if ((url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) throw new HermesConfigError("경로/쿼리 없는 기본 URL만 허용")
  const origin = `${url.protocol}//${url.host}`
  const allowed = LOOPBACK.has(url.hostname) || adminAllowlist.includes(origin)
  if (!allowed) throw new HermesConfigError(`허용되지 않은 Hermes 주소입니다 (loopback 또는 MEETING_WORKFLOW_HERMES_ALLOWED_ORIGINS에 명시 필요): ${url.hostname}`)
  return origin
}

export const MIN_JOB_TIMEOUT_SECONDS = 3600

export function hermesConfigFromEnv(env: NodeJS.ProcessEnv = process.env): { config: HermesConfig | null; problem: string | null } {
  const base = env.MEETING_WORKFLOW_HERMES_BASE_URL?.trim()
  if (!base) return { config: null, problem: "MEETING_WORKFLOW_HERMES_BASE_URL 미설정" }
  try {
    const allowlist = (env.MEETING_WORKFLOW_HERMES_ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean)
    const baseUrl = checkHermesUrl(base, allowlist)
    let apiKey = env.MEETING_WORKFLOW_HERMES_API_KEY?.trim() ?? ""
    const keyFile = env.MEETING_WORKFLOW_HERMES_API_KEY_FILE?.trim()
    if (!apiKey && keyFile) apiKey = readFileSync(keyFile, "utf8").trim()
    if (!apiKey) return { config: null, problem: "Hermes API 키 미설정 (MEETING_WORKFLOW_HERMES_API_KEY_FILE)" }
    if (/[\s\r\n]/.test(apiKey)) return { config: null, problem: "Hermes API 키 형식 오류" }
    const t = Number(env.MEETING_WORKFLOW_AGENT_JOB_TIMEOUT_SECONDS ?? MIN_JOB_TIMEOUT_SECONDS)
    const timeoutSeconds = Number.isFinite(t) ? Math.max(MIN_JOB_TIMEOUT_SECONDS, Math.floor(t)) : MIN_JOB_TIMEOUT_SECONDS
    return { config: { baseUrl, apiKey, timeoutSeconds }, problem: null }
  } catch (e) {
    return { config: null, problem: e instanceof HermesConfigError ? e.message : "Hermes 설정을 읽을 수 없습니다" }
  }
}

export type HermesRun = {
  run_id: string
  status: string
  output?: string
  error?: unknown
  session_id?: string
  usage?: Record<string, number>
  runtime?: Record<string, unknown>
  admission_id?: string
  execution_generation?: number
  [k: string]: unknown
}

export class HermesHttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message)
  }
}

const RUN_ID_RE = /^run_[A-Za-z0-9]{8,64}$/

export type HermesModelOption = { provider: string; model: string; label: string }
export type HermesModelCatalog = { options: HermesModelOption[]; defaultModel: string; defaultProvider: string }

export class HermesClient {
  constructor(
    private cfg: HermesConfig,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  get baseUrl() {
    return this.cfg.baseUrl
  }

  private async req(method: string, path: string, init: { body?: unknown; headers?: Record<string, string>; timeoutMs?: number; auth?: boolean } = {}) {
    const headers: Record<string, string> = { ...(init.headers ?? {}) }
    if (init.auth !== false) headers.Authorization = `Bearer ${this.cfg.apiKey}`
    if (init.body !== undefined) headers["Content-Type"] = "application/json"
    const res = await this.fetchImpl(this.cfg.baseUrl + path, {
      method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      redirect: "manual",
      signal: AbortSignal.timeout(init.timeoutMs ?? 20_000),
    })
    if (res.status >= 300 && res.status < 400) throw new HermesHttpError(res.status, "redirect_refused", "Hermes 응답의 redirect는 따르지 않습니다")
    const text = await res.text()
    let json: unknown = null
    try {
      json = text ? JSON.parse(text) : null
    } catch {
      json = null
    }
    if (!res.ok) {
      const err = (json as { error?: { code?: string; message?: string } } | null)?.error
      throw new HermesHttpError(res.status, err?.code ?? `http_${res.status}`, (err?.message ?? text.slice(0, 200)) || `HTTP ${res.status}`)
    }
    return { json, headers: res.headers, status: res.status }
  }

  async health() {
    return (await this.req("GET", "/health", { auth: false, timeoutMs: 5000 })).json as { status?: string; version?: string }
  }

  async modelOptions(): Promise<HermesModelCatalog> {
    const { json } = await this.req("GET", "/api/model/options?include_unconfigured=false", { timeoutMs: 30000 })
    const payload = json as { providers?: Array<{ slug?: unknown; name?: unknown; models?: unknown }>; model?: unknown; provider?: unknown } | null
    if (!payload || !Array.isArray(payload.providers)) throw new HermesHttpError(502, "bad_models", "Hermes 모델 목록 형식 오류")
    const options: HermesModelOption[] = []
    for (const p of payload.providers) {
      if (!p || typeof p.slug !== "string" || !Array.isArray(p.models)) continue
      for (const model of p.models) if (typeof model === "string") options.push({ provider: p.slug, model, label: `${typeof p.name === "string" ? p.name : p.slug} / ${model}` })
    }
    return { options, defaultModel: typeof payload.model === "string" ? payload.model : "", defaultProvider: typeof payload.provider === "string" ? payload.provider : "" }
  }

  async capabilities() {
    return (await this.req("GET", "/v1/capabilities", { timeoutMs: 8000 })).json as { features?: Record<string, unknown> }
  }

  async createRun(args: { input: string; instructions: string; sessionId: string; idempotencyKey: string; model?: string; provider?: string; reasoningEffort?: string }): Promise<{ runId: string; replayed: boolean }> {
    const { json, headers } = await this.req("POST", "/v1/runs", {
      body: {
        input: args.input,
        instructions: args.instructions,
        session_id: args.sessionId,
        ...(args.model ? { model: args.model, provider: args.provider } : {}),
        ...(args.reasoningEffort ? { model_options: { reasoning_effort: args.reasoningEffort } } : {}),
      },
      headers: { "Idempotency-Key": args.idempotencyKey },
      timeoutMs: 60_000,
    })
    const runId = (json as { run_id?: string })?.run_id ?? ""
    if (!RUN_ID_RE.test(runId)) throw new HermesHttpError(500, "bad_run_id", "Hermes가 올바른 run_id를 돌려주지 않았습니다")
    return { runId, replayed: headers.get("Idempotency-Replayed") === "true" || (json as { replayed?: boolean })?.replayed === true }
  }

  async getRun(runId: string): Promise<HermesRun> {
    if (!RUN_ID_RE.test(runId)) throw new HermesHttpError(400, "bad_run_id", "잘못된 run_id")
    return (await this.req("GET", `/v1/runs/${runId}`, { timeoutMs: 20_000 })).json as HermesRun
  }

  async stopRun(runId: string): Promise<void> {
    if (!RUN_ID_RE.test(runId)) throw new HermesHttpError(400, "bad_run_id", "잘못된 run_id")
    await this.req("POST", `/v1/runs/${runId}/stop`, { body: {}, timeoutMs: 20_000 })
  }
}
