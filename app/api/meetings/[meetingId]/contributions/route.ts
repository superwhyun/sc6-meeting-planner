import { NextResponse } from "next/server"

import { addContribution, listContributions } from "@/lib/meeting-workflow/contributions"
import { parseId, route } from "@/lib/meeting-workflow/http"
import { WorkflowError } from "@/lib/meeting-workflow/service"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type P = { meetingId: string }

export const GET = route<P>((_req, { meetingId }) => NextResponse.json({ contributions: listContributions(parseId(meetingId)) }))

/** 기고서 파일 하나 등록: file + (workItemId) 또는 (title, submitterName, submitterEmail). */
export const POST = route<P>(async (req, { meetingId }) => {
  const form = await req.formData()
  const file = form.get("file")
  if (!(file instanceof File)) throw new WorkflowError(400, "파일을 첨부하세요")
  const contribution = addContribution(
    parseId(meetingId),
    { workItemId: form.get("workItemId"), title: form.get("title"), submitterName: form.get("submitterName"), submitterEmail: form.get("submitterEmail") },
    file.name,
    new Uint8Array(await file.arrayBuffer()),
  )
  return NextResponse.json({ contribution }, { status: 201 })
})
