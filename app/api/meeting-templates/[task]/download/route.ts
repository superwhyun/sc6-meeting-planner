import { readFileSync } from "node:fs"

import { NextResponse } from "next/server"

import { route } from "@/lib/meeting-workflow/http"
import { WorkflowError } from "@/lib/meeting-workflow/service"
import { parseGroupType, parseTask, stageTemplate } from "@/lib/meeting-workflow/stage-templates"
import { contentDisposition } from "@/lib/meeting-workflow/storage"

/** ?type=WG|AG|AHG (없으면 WG) */
const typeParam = (req: Request) => parseGroupType(new URL(req.url).searchParams.get("type") || "WG")

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** 현재 사용 중인 단계 템플릿 내려받기(편집 후 다시 올려 교체). */
export const GET = route<{ task: string }>((req, { task }) => {
  const t = stageTemplate(parseTask(task), typeParam(req))
  if (!t.ok) throw new WorkflowError(409, t.problem ?? "사용할 수 없는 템플릿입니다")
  return new NextResponse(new Uint8Array(readFileSync(t.absPath)), {
    headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "Content-Disposition": contentDisposition(t.fileName), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  })
})
