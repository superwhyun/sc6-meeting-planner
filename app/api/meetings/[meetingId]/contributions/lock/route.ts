import { NextResponse } from "next/server"

import { setContributionNumbersLocked } from "@/lib/meeting-workflow/contributions"
import { parseId, readJson, route } from "@/lib/meeting-workflow/http"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** 기고서/결과문서 번호 고정/해제: { locked: boolean, kind?: 'input' | 'output' } */
export const POST = route<{ meetingId: string }>(async (req, { meetingId }) => {
  const body = await readJson(req)
  const kind = body.kind === "output" ? "output" : "input"
  return NextResponse.json({ meeting: setContributionNumbersLocked(parseId(meetingId), body.locked === true, kind) })
})
