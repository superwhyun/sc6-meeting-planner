import { NextResponse } from "next/server"

import { contributionsZip } from "@/lib/meeting-workflow/contributions"
import { parseId, route } from "@/lib/meeting-workflow/http"
import { contentDisposition } from "@/lib/meeting-workflow/storage"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** 기고서 전체 다운로드(ZIP, 파일명 "N590-원래파일명"). */
export const GET = route<{ meetingId: string }>((_req, { meetingId }) => {
  const { bytes, fileName } = contributionsZip(parseId(meetingId))
  return new NextResponse(new Uint8Array(bytes), { headers: { "Content-Type": "application/zip", "Content-Disposition": contentDisposition(fileName), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } })
})
