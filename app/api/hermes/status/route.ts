import { NextResponse } from "next/server"

import { HermesClient, hermesConfigFromEnv } from "@/lib/meeting-workflow/agent/hermes"
import { workerStatus } from "@/lib/meeting-workflow/agent/jobs"
import { route } from "@/lib/meeting-workflow/http"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const GET = route(() => NextResponse.json({ configured: Boolean(hermesConfigFromEnv().config), worker: workerStatus() }))
export const POST = route(async () => {
  const { config, problem } = hermesConfigFromEnv()
  if (!config) return NextResponse.json({ configured: false, error: problem })
  const client = new HermesClient(config)
  try {
    const health = await client.health()
    return NextResponse.json({ configured: true, connected: health.status === "ok", worker: workerStatus() })
  } catch (error) {
    console.error("[v0] Hermes 연결 확인 실패:", error)
    return NextResponse.json({ configured: true, connected: false, error: "Hermes에 연결할 수 없습니다", worker: workerStatus() })
  }
})
