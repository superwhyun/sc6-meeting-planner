import { NextResponse } from "next/server"

import { deleteContribution } from "@/lib/meeting-workflow/contributions"
import { parseId, route } from "@/lib/meeting-workflow/http"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const DELETE = route<{ meetingId: string; contributionId: string }>((_req, { meetingId, contributionId }) => {
  deleteContribution(parseId(meetingId), parseId(contributionId))
  return NextResponse.json({ ok: true })
})
