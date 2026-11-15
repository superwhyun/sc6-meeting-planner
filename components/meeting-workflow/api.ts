"use client"

import type { Issue } from "@/lib/meeting-workflow/schemas"

export type ApiResult<T> = { ok: true; status: number; body: T } | { ok: false; status: number; error: string; issues: Issue[] }

/** 회의 workflow API 호출. 오류는 사용자에게 보여줄 메시지와 필드 이슈로 정리한다. */
export async function api<T>(path: string, init: { method?: string; json?: unknown; form?: FormData } = {}): Promise<ApiResult<T>> {
  try {
    const res = await fetch(path, {
      method: init.method ?? (init.json !== undefined || init.form ? "POST" : "GET"),
      headers: init.json !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: init.form ?? (init.json !== undefined ? JSON.stringify(init.json) : undefined),
      cache: "no-store",
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) return { ok: false, status: res.status, error: body.error ?? `요청 실패 (${res.status})`, issues: body.issues ?? [] }
    return { ok: true, status: res.status, body: body as T }
  } catch (error) {
    console.error("[v0] 회의 workflow API 오류:", error)
    return { ok: false, status: 0, error: "서버에 연결할 수 없습니다", issues: [] }
  }
}
