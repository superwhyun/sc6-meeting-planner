import { NextResponse } from "next/server"

import { uuidSchema } from "./schemas.ts"
import { WorkflowError } from "./service.ts"
import { UnsafePathError } from "./storage.ts"

/**
 * 기본은 로컬 전용. 사용자 승인된 무로그인 Tailscale 배포 시
 * MEETING_WORKFLOW_TAILNET_IP에 정확한 Tailscale IPv4 하나를 지정하고
 * 서버도 그 IP에만 bind한다. 사용자가 승인한 경우 MEETING_WORKFLOW_LAN_IP에
 * 이 서버의 사설 LAN IPv4 하나(10/8, 172.16/12, 192.168/16)를 추가로 지정할 수 있다
 * (같은 LAN의 누구나 로그인 없이 접근 가능). Host allowlist는 인증이나 ACL을 대신하지 않는다.
 * Origin 일치와 cross-site 요청 거부는 유지한다.
 */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"])

export function hostAllowed(host: string | null): boolean {
  if (!host) return false
  const hostname = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0]
  if (LOCAL_HOSTS.has(hostname.toLowerCase())) return true
  const tailnetIP = configuredIP(process.env.MEETING_WORKFLOW_TAILNET_IP, /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/)
  const lanIP = configuredIP(process.env.MEETING_WORKFLOW_LAN_IP, /^(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}$/)
  const publicHost = (process.env.MEETING_WORKFLOW_PUBLIC_HOST || "").trim().toLowerCase()
  return (!!tailnetIP && hostname === tailnetIP) || (!!lanIP && hostname === lanIP) || (!!publicHost && hostname === publicHost)
}

/** 환경변수의 IPv4가 허용 대역 형식이고 각 자리가 255 이하일 때만 사용한다. */
function configuredIP(value: string | undefined, range: RegExp): string | null {
  if (!value || !range.test(value)) return null
  if (value.split(".").some((part) => Number(part) > 255)) return null
  return value
}

export function guardRequest(req: Request): NextResponse | null {
  const host = req.headers.get("host")
  if (!hostAllowed(host)) {
    return NextResponse.json({ error: "회의 workflow는 로컬 전용입니다 (인증 미구현). 외부 접근이 차단되었습니다." }, { status: 403 })
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    const origin = req.headers.get("origin")
    if (origin) {
      let originHost = ""
      try {
        originHost = new URL(origin).host
      } catch {
        originHost = ""
      }
      if (originHost !== host) return NextResponse.json({ error: "다른 출처에서 온 요청은 허용되지 않습니다" }, { status: 403 })
    }
    if (req.headers.get("sec-fetch-site") === "cross-site") return NextResponse.json({ error: "cross-site 요청은 허용되지 않습니다" }, { status: 403 })
  }
  return null
}

export function parseId(value: string): string {
  const parsed = uuidSchema.safeParse(value)
  if (!parsed.success) throw new WorkflowError(404, "잘못된 ID입니다")
  return parsed.data
}

type Ctx<P> = { params: Promise<P> }

/** 공통 처리: 로컬 전용 guard + 오류를 JSON으로 변환. 내부 오류 상세는 응답에 싣지 않는다. */
export function route<P>(fn: (req: Request, params: P) => Promise<Response> | Response) {
  return async (req: Request, ctx: Ctx<P>) => {
    const blocked = guardRequest(req)
    if (blocked) return blocked
    try {
      return await fn(req, await ctx.params)
    } catch (e) {
      if (e instanceof WorkflowError) return NextResponse.json({ error: e.message, issues: e.issues }, { status: e.status })
      if (e instanceof UnsafePathError) return NextResponse.json({ error: "허용되지 않는 경로입니다" }, { status: 400 })
      if (e instanceof SyntaxError) return NextResponse.json({ error: "JSON 형식이 올바르지 않습니다" }, { status: 400 })
      console.error("[v0] 요청 처리 실패:", e)
      return NextResponse.json({ error: "서버 오류가 발생했습니다" }, { status: 500 })
    }
  }
}

export async function readJson(req: Request, maxBytes = 1024 * 1024): Promise<Record<string, unknown>> {
  const text = await req.text()
  if (text.length > maxBytes) throw new WorkflowError(413, "요청이 너무 큽니다")
  const value = JSON.parse(text)
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new WorkflowError(400, "JSON 객체가 필요합니다")
  return value as Record<string, unknown>
}

export function expectVersion(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw new WorkflowError(400, "version 값이 필요합니다")
  return value
}
