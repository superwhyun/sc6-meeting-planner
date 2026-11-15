import { NextResponse } from "next/server"

import { parseId, readJson, route } from "@/lib/meeting-workflow/http"
import { updateMeetingDecision } from "@/lib/meeting-workflow/service"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** Meeting Minutes 탭 "기고서 외 결정" 한 칸 저장: { key, value } */
export const PUT = route<{ meetingId: string }>(async (req, { meetingId }) => {
  const body = await readJson(req)
  return NextResponse.json({ meeting: updateMeetingDecision(parseId(meetingId), body.key, body.value) })
})
