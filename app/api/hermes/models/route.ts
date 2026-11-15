import { NextResponse } from "next/server"

import { HermesClient, hermesConfigFromEnv } from "@/lib/meeting-workflow/agent/hermes"
import { route } from "@/lib/meeting-workflow/http"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const GET = route(async () => {
  const { config } = hermesConfigFromEnv()
  if (!config) return NextResponse.json({ error: "Hermes 연결 설정이 필요합니다" }, { status: 503 })
  try { return NextResponse.json(await new HermesClient(config).modelOptions()) }
  catch (error) {
    console.error("[v0] Hermes 모델 목록 조회 실패:", error)
    return NextResponse.json({ error: "모델 목록을 불러오지 못했습니다. 저장된 선택은 유지됩니다." }, { status: 502 })
  }
})
