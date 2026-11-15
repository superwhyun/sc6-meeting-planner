import { NextResponse } from "next/server"

import { inputFile } from "@/lib/meeting-workflow/agent/jobs"
import { parseId, route } from "@/lib/meeting-workflow/http"
import { contentDisposition } from "@/lib/meeting-workflow/storage"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const GET = route<{ meetingId: string; inputId: string }>((_req, { meetingId, inputId }) => {
  const f = inputFile(parseId(meetingId), parseId(inputId))
  return new NextResponse(new Uint8Array(f.bytes), {
    headers: { "Content-Type": "application/octet-stream", "Content-Disposition": contentDisposition(f.name), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  })
})
