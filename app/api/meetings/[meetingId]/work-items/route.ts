import { NextResponse } from "next/server"

import { parseId, readJson, route } from "@/lib/meeting-workflow/http"
import { WorkflowError } from "@/lib/meeting-workflow/service"
import {
  getMeetingWorkItemsOverview,
  syncAgendaItemsFromWorkItems,
  syncWorkItemsFromSheet,
  updateMeetingWorkItem,
} from "@/lib/meeting-workflow/work-items"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type P = { meetingId: string }

export const GET = route<P>((_req, { meetingId }) => {
  const id = parseId(meetingId)
  return NextResponse.json({ overview: getMeetingWorkItemsOverview(id) })
})

export const POST = route<P>(async (req, { meetingId }) => {
  const id = parseId(meetingId)
  const body = await readJson(req)
  if (body.action === "sync_agenda") {
    const { meeting, addedCount, updatedCount } = syncAgendaItemsFromWorkItems(id)
    return NextResponse.json({
      overview: getMeetingWorkItemsOverview(id),
      meeting,
      addedCount,
      updatedCount,
    })
  }
  const overview = syncWorkItemsFromSheet(id, {
    spreadsheetUrl: typeof body.spreadsheetUrl === "string" ? body.spreadsheetUrl : undefined,
    sheetName: typeof body.sheetName === "string" ? body.sheetName : undefined,
    liaisonSheetName: typeof body.liaisonSheetName === "string" ? body.liaisonSheetName : undefined,
    editorsSheetName: typeof body.editorsSheetName === "string" ? body.editorsSheetName : undefined,
  })
  return NextResponse.json({ overview })
})

export const PUT = route<P>(async (req, { meetingId }) => {
  const id = parseId(meetingId)
  const body = await readJson(req)
  const workItemId = typeof body.workItemId === "string" ? body.workItemId.trim() : ""
  if (!workItemId) throw new WorkflowError(400, "workItemId가 필요합니다")
  const overview = updateMeetingWorkItem(id, workItemId, {
    category: body.category,
    status: body.status,
    decisionNote: body.decisionNote,
    outputNumberExcluded: body.outputNumberExcluded,
  })
  return NextResponse.json({ overview })
})
