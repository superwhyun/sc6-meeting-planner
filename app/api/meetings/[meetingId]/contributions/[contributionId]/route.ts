import { NextResponse } from "next/server"

import { deleteContribution, listContributions, updateContributionNote } from "@/lib/meeting-workflow/contributions"
import { parseId, readJson, route } from "@/lib/meeting-workflow/http"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const PUT = route<{ meetingId: string; contributionId: string }>(async (req, { meetingId, contributionId }) => {
  const body = await readJson(req)
  const id = parseId(meetingId)
  const contribution = updateContributionNote(id, parseId(contributionId), body.decisionNote)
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
