import { NextResponse } from "next/server"

import { deleteInput } from "@/lib/meeting-workflow/agent/jobs"
import { parseId, route } from "@/lib/meeting-workflow/http"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const DELETE = route<{ meetingId: string; inputId: string }>((_req, { meetingId, inputId }) => {
  deleteInput(parseId(meetingId), parseId(inputId))
  return NextResponse.json({ ok: true })
})
