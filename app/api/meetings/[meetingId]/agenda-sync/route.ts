import { NextResponse } from "next/server"

import { collectMeetingCsvAgendaItems } from "@/lib/meeting-workflow/agent/jobs"
import { parseId, route } from "@/lib/meeting-workflow/http"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type P = { meetingId: string }

/** 회의에 이미 첨부된 CSV 파일들에서 기고서 안건 목록을 추출해 반환한다. */
export const POST = route<P>((_req, { meetingId }) => {
  const id = parseId(meetingId)
  return NextResponse.json({ items: collectMeetingCsvAgendaItems(id) })
})
