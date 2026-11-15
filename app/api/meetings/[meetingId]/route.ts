import { NextResponse } from "next/server"

import { deleteMeeting } from "@/lib/meeting-workflow/agent/jobs"
import { expectVersion, parseId, readJson, route } from "@/lib/meeting-workflow/http"
import { getMeeting, updateMeeting } from "@/lib/meeting-workflow/service"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type P = { meetingId: string }

export const GET = route<P>((_req, { meetingId }) => NextResponse.json({ meeting: getMeeting(parseId(meetingId)) }))

export const PUT = route<P>(async (req, { meetingId }) => {
  const body = await readJson(req)
  return NextResponse.json({ meeting: updateMeeting(parseId(meetingId), body.meeting, expectVersion(body.version)) })
})

export const DELETE = route<P>((_req, { meetingId }) => {
  deleteMeeting(parseId(meetingId))
  return NextResponse.json({ ok: true })
})
