import { NextResponse } from "next/server"

import { deleteJob, getJob } from "@/lib/meeting-workflow/agent/jobs"
import { parseId, route } from "@/lib/meeting-workflow/http"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const GET = route<{ meetingId: string; jobId: string }>((_req, { meetingId, jobId }) => NextResponse.json({ job: getJob(parseId(meetingId), parseId(jobId)) }))

export const DELETE = route<{ meetingId: string; jobId: string }>((_req, { meetingId, jobId }) => {
  deleteJob(parseId(meetingId), parseId(jobId))
  return NextResponse.json({ ok: true })
})
