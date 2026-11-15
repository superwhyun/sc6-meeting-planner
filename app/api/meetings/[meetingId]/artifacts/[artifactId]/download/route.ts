import { NextResponse } from "next/server"

import { artifactFile } from "@/lib/meeting-workflow/agent/jobs"
import { parseId, route } from "@/lib/meeting-workflow/http"
import { contentDisposition } from "@/lib/meeting-workflow/storage"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const GET = route<{ meetingId: string; artifactId: string }>((_req, { meetingId, artifactId }) => {
  const f = artifactFile(parseId(meetingId), parseId(artifactId))
  return new NextResponse(new Uint8Array(f.bytes), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "Content-Disposition": contentDisposition(f.fileName),
      "Content-Length": String(f.bytes.length),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  })
})
