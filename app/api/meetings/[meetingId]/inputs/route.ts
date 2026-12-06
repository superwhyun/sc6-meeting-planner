import { NextResponse } from "next/server"

import { addInput, listInputs } from "@/lib/meeting-workflow/agent/jobs"
import { checkInputFile, InputFileError } from "@/lib/meeting-workflow/agent/files"
import { MAX_INPUT_BYTES, MAX_UPLOAD_FILES, MAX_UPLOAD_TOTAL_BYTES, RESOLUTION_RECOMMENDATION_NOTE } from "@/lib/meeting-workflow/file-limits"
import { parseId, route } from "@/lib/meeting-workflow/http"
import { syncAgendaItemsFromCsv, WorkflowError } from "@/lib/meeting-workflow/service"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type P = { meetingId: string }

export const GET = route<P>((_req, { meetingId }) => NextResponse.json({ inputs: listInputs(parseId(meetingId)) }))

/** 회의 입력 파일 업로드(여러 개). 해석하지 않고 형식·크기·zip 구조만 검사해 원본을 보관한다. */
export const POST = route<P>(async (req, { meetingId }) => {
  const id = parseId(meetingId)
  const declared = Number(req.headers.get("content-length") ?? "0")
  if (declared > MAX_UPLOAD_TOTAL_BYTES + 256 * 1024) throw new WorkflowError(413, "업로드가 너무 큽니다")
  const form = await req.formData()
  const files = form.getAll("files").filter((f): f is File => f instanceof File)
  const note = typeof form.get("note") === "string" ? String(form.get("note")) : ""
  if (files.length === 0 || files.length > MAX_UPLOAD_FILES) throw new WorkflowError(400, `파일을 1~${MAX_UPLOAD_FILES}개 첨부하세요`)
  if (note === RESOLUTION_RECOMMENDATION_NOTE && files.length !== 1) throw new WorkflowError(400, "수정한 Recommendation DOCX는 하나만 올릴 수 있습니다.")
  if (files.reduce((sum, f) => sum + f.size, 0) > MAX_UPLOAD_TOTAL_BYTES) throw new WorkflowError(413, "한 번에 첨부할 파일의 총 크기는 50MB 이하여야 합니다")
  // Validate the whole batch before storing anything, so one bad file does not leave partial uploads.
  const prepared = []
  for (const file of files) {
    if (file.size > MAX_INPUT_BYTES) throw new WorkflowError(413, `${file.name}: 최대 10MB까지 첨부할 수 있습니다`)
    const bytes = new Uint8Array(await file.arrayBuffer())
    try { checkInputFile(file.name, bytes) } catch (error) {
      if (error instanceof InputFileError) throw new WorkflowError(400, `${file.name}: ${error.message}`)
      throw error
    }
    prepared.push({ file, bytes })
  }
  const added = []
  const csvTexts: string[] = []
  for (const { file, bytes } of prepared) {
    const input = addInput(id, file.name, bytes, note)
    added.push(input)
    if (input.ext === "csv") csvTexts.push(new TextDecoder("utf-8", { fatal: false }).decode(bytes))
  }
  const agendaSync = csvTexts.length ? syncAgendaItemsFromCsv(id, csvTexts) : null
  return NextResponse.json(
    {
      inputs: added,
      ...(agendaSync ? { agendaSync: { addedCount: agendaSync.addedCount, updatedCount: agendaSync.updatedCount }, meeting: agendaSync.meeting } : {}),
    },
    { status: 201 },
  )
})
