import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import { NextRequest } from "next/server"

import { closeDb } from "../../lib/meeting-workflow/db.ts"

/** TEST DATA — 합성 회의 정보. 실제 회의/인물이 아님. */
export const TEST_MEETING = {
  committee: "ISO/IEC JTC 1/SC 6",
  group: "WG 7",
  name: "TEST DATA synthetic WG 7 meeting",
  startDate: "2026-11-30",
  endDate: "2026-12-04",
  timezone: "Asia/Seoul",
  venue: "Testville, Exampleland (TEST DATA)",
  mode: "hybrid",
  convenor: "Mx. Test CONVENOR",
  docNumber: "Nxxx",
  draftStage: "First draft",
} as const

/** 테스트마다 TMPDIR 아래 새 데이터 디렉터리 사용 (실제 data/ 디렉터리 건드리지 않음). */
export function freshDataDir(): string {
  closeDb()
  const dir = mkdtempSync(path.join(tmpdir(), "mw-test-"))
  process.env.MEETING_WORKFLOW_DATA_DIR = dir
  return dir
}

export function req(url: string, init: { method?: string; body?: unknown; headers?: Record<string, string>; form?: FormData } = {}) {
  const headers: Record<string, string> = { host: "127.0.0.1:3999", ...(init.headers ?? {}) }
  if (init.form) return new NextRequest(`http://127.0.0.1:3999${url}`, { method: init.method ?? "POST", body: init.form, headers })
  if (init.body !== undefined) headers["content-type"] = "application/json"
  return new NextRequest(`http://127.0.0.1:3999${url}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
}

export const ctx = <P,>(params: P) => ({ params: Promise.resolve(params) })
