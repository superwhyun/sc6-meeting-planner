import { NextResponse } from "next/server"

import { deleteArtifact } from "@/lib/meeting-workflow/agent/jobs"
import { parseId, route } from "@/lib/meeting-workflow/http"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const DELETE = route<{ meetingId: string; artifactId: string }>((_req, { meetingId, artifactId }) => {
  deleteArtifact(parseId(meetingId), parseId(artifactId))
  return NextResponse.json({ ok: true })
})
