import { NextResponse } from "next/server"

import { deleteContribution, listContributions, setContributionManualNumber, updateContributionNote } from "@/lib/meeting-workflow/contributions"
import { parseId, readJson, route } from "@/lib/meeting-workflow/http"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const PUT = route<{ meetingId: string; contributionId: string }>(async (req, { meetingId, contributionId }) => {
  const body = await readJson(req)
  const id = parseId(meetingId)
  // { manualNumber: "N593" | "" } 이면 번호 수동 지정/해제, 아니면 결정 메모 저장
  const contribution = "manualNumber" in body
    ? setContributionManualNumber(id, parseId(contributionId), body.manualNumber)
    : updateContributionNote(id, parseId(contributionId), body.decisionNote)
  return NextResponse.json({
    contribution,
    inputs: listContributions(id, "input"),
    outputs: listContributions(id, "output"),
  })
})

export const DELETE = route<{ meetingId: string; contributionId: string }>((_req, { meetingId, contributionId }) => {
  deleteContribution(parseId(meetingId), parseId(contributionId))
  return NextResponse.json({ ok: true })
})
