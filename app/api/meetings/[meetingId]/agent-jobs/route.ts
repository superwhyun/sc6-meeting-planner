import { NextResponse } from "next/server"

import { hermesConfigFromEnv } from "@/lib/meeting-workflow/agent/hermes"
import { createJob, listDocuments, listInputs, listJobs } from "@/lib/meeting-workflow/agent/jobs"
import { jobProgress } from "@/lib/meeting-workflow/agent/progress"
import { AGENT_TASK_LABELS, TASK_PROMPTS } from "@/lib/meeting-workflow/agent/prompt"
import { parseId, readJson, route } from "@/lib/meeting-workflow/http"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type P = { meetingId: string }

export const GET = route<P>((_req, { meetingId }) => {
  const id = parseId(meetingId)
  return NextResponse.json({ jobs: listJobs(id).map((job) => ({ ...job, progress: jobProgress(job) })), inputs: listInputs(id), documents: listDocuments(id), tasks: AGENT_TASK_LABELS, prompts: TASK_PROMPTS, TASK_PROMPTS })
})

/** Hermes 작업 요청 등록(durable queue). 실제 실행은 별도 worker가 한다. */
export const POST = route<P>(async (req, { meetingId }) => {
  const id = parseId(meetingId)
  const body = await readJson(req)
  const { config } = hermesConfigFromEnv()
  const { job, deduplicated } = createJob(id, body, { timeoutSeconds: config?.timeoutSeconds })
  return NextResponse.json({ job, deduplicated }, { status: deduplicated ? 200 : 201 })
})
