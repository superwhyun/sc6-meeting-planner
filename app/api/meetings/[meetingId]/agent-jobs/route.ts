import { NextResponse } from "next/server"

import { hermesConfigFromEnv } from "@/lib/meeting-workflow/agent/hermes"
import { createJob, listDocuments, listInputs, listJobs, listPendingClarifications } from "@/lib/meeting-workflow/agent/jobs"
import { jobProgress } from "@/lib/meeting-workflow/agent/progress"
import { AGENT_TASK_LABELS, TASK_PROMPTS } from "@/lib/meeting-workflow/agent/prompt"
import { parseId, readJson, route } from "@/lib/meeting-workflow/http"
import { WorkflowError } from "@/lib/meeting-workflow/service"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type P = { meetingId: string }

export const GET = route<P>((_req, { meetingId }) => {
  const id = parseId(meetingId)
  return NextResponse.json({
    jobs: listJobs(id).map((job) => ({ ...job, progress: jobProgress(job) })),
    pendingClarifications: listPendingClarifications(id),
    inputs: listInputs(id),
    documents: listDocuments(id),
    tasks: AGENT_TASK_LABELS,
    prompts: TASK_PROMPTS,
    TASK_PROMPTS,
  })
})

/** Hermes 작업 요청 등록(durable queue). 실제 실행은 별도 worker가 한다. */
export const POST = route<P>(async (req, { meetingId }) => {
  const id = parseId(meetingId)
  const body = await readJson(req)
  if (body.generationMode === "final" && body.resume === undefined) {
    throw new WorkflowError(409, "생성된 DOCX를 바로 내려받을 수 있습니다. 문서를 수정하려면 문서 생성을 다시 요청하세요.")
  }
  const { config } = hermesConfigFromEnv()
  const generationMode = !body.parentJobId && body.generationMode == null ? "draft" : body.generationMode
  const { job, deduplicated } = createJob(id, { ...body, generationMode }, { timeoutSeconds: config?.timeoutSeconds })
  return NextResponse.json({ job, deduplicated }, { status: deduplicated ? 200 : 201 })
})
