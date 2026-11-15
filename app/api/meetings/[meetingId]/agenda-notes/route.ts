import { NextResponse } from "next/server"

import { parseId, readJson, route } from "@/lib/meeting-workflow/http"
import { updateAgendaNote } from "@/lib/meeting-workflow/service"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type P = { meetingId: string }

/** Meeting Minutes 탭: 기고서 하나의 논의 내용과 Output N-Doc 저장. */
export const PUT = route<P>(async (req, { meetingId }) => {
  const body = await readJson(req)
  const meeting = updateAgendaNote(parseId(meetingId), parseId(String(body.itemId ?? "")), { discussion: body.discussion, outputDocs: body.outputDocs })
  return NextResponse.json({ meeting })
})
