import { NextResponse } from "next/server"

import { requestCancel } from "@/lib/meeting-workflow/agent/jobs"
import { parseId, route } from "@/lib/meeting-workflow/http"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const POST = route<{ meetingId: string; jobId: string }>((_req, { meetingId, jobId }) => NextResponse.json({ job: requestCancel(parseId(meetingId), parseId(jobId)) }))
