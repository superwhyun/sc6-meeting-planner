import { NextResponse } from "next/server"

import { addContribution, computeOutputAllocation, listContributions } from "@/lib/meeting-workflow/contributions"
import { parseId, route } from "@/lib/meeting-workflow/http"
import { WorkflowError } from "@/lib/meeting-workflow/service"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type P = { meetingId: string }

export const GET = route<P>((req, { meetingId }) => {
  const id = parseId(meetingId)
  const kind = new URL(req.url).searchParams.get("kind") === "output" ? "output" : "input"
  const inputs = listContributions(id, "input")
  const { outputs, byWorkItem: outputNumbersByWorkItem } = computeOutputAllocation(id)
  return NextResponse.json({
    contributions: kind === "output" ? outputs : inputs,
    inputs,
    outputs,
    outputNumbersByWorkItem,
  })
})

/** 기고서/결과문서 파일 하나 등록: file + kind('input'|'output') + (workItemId) 또는 (title, submitterName, submitterEmail). */
export const POST = route<P>(async (req, { meetingId }) => {
  const form = await req.formData()
  const file = form.get("file")
  if (!(file instanceof File)) throw new WorkflowError(400, "파일을 첨부하세요")
  const contribution = addContribution(
    parseId(meetingId),
    {
      kind: form.get("kind"),
      workItemId: form.get("workItemId"),
      title: form.get("title"),
      submitterName: form.get("submitterName"),
      submitterEmail: form.get("submitterEmail"),
    },
    file.name,
    new Uint8Array(await file.arrayBuffer()),
  )
  return NextResponse.json({ contribution }, { status: 201 })
})
