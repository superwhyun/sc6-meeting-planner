import { NextResponse } from "next/server"

import { route } from "@/lib/meeting-workflow/http"
import { WorkflowError } from "@/lib/meeting-workflow/service"
import { MAX_TEMPLATE_BYTES, parseGroupType, parseTask, replaceStageTemplate, stageTemplate, type StageTemplate } from "@/lib/meeting-workflow/stage-templates"

/** ?type=WG|AG|AHG (없으면 WG) */
const typeParam = (req: Request) => parseGroupType(new URL(req.url).searchParams.get("type") || "WG")

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type P = { task: string }
const view = ({ absPath: _a, ...t }: StageTemplate) => t

export const GET = route<P>((req, { task }) => NextResponse.json({ template: view(stageTemplate(parseTask(task), typeParam(req))) }))

/** 단계 템플릿 교체(.docx 하나). ?type= 그룹 종류(WG/AG/AHG)의 회의에만 적용된다. */
export const POST = route<P>(async (req, { task }) => {
  const stage = parseTask(task)
  if (Number(req.headers.get("content-length") ?? "0") > MAX_TEMPLATE_BYTES + 256 * 1024) throw new WorkflowError(413, "템플릿은 최대 10MB까지 올릴 수 있습니다")
  const form = await req.formData()
  const file = form.get("file")
  if (!(file instanceof File)) throw new WorkflowError(400, "템플릿 파일을 첨부하세요")
  const result = await replaceStageTemplate(stage, file.name, new Uint8Array(await file.arrayBuffer()), typeParam(req))
  return NextResponse.json({ ...result, template: view(result.template) }, { status: 201 })
})
