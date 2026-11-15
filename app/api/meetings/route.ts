import { NextResponse } from "next/server"

import { readJson, route } from "@/lib/meeting-workflow/http"
import { createMeeting, listMeetings } from "@/lib/meeting-workflow/service"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const GET = route(() => NextResponse.json({ meetings: listMeetings() }))

export const POST = route(async (req) => {
  const body = await readJson(req)
  return NextResponse.json({ meeting: createMeeting(body) }, { status: 201 })
})
