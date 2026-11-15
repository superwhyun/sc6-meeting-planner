import { randomUUID } from "node:crypto"

import PizZip from "pizzip"

import { addInput, deleteInput } from "./agent/jobs.ts"
import { MAX_CONTRIBUTION_BYTES } from "./file-limits.ts"
import { readStored } from "./storage.ts"
import { getDb } from "./db.ts"
import { getMeeting, WorkflowError } from "./service.ts"
import { getMeetingWorkItemsOverview } from "./work-items.ts"

/**
 * Input Contribution 탭: 회의 전에 받은 기고서.
 * - Work Item 기고서: workItemId가 있는 것 (제출/미제출 구분용)
 * - 그 밖의 문서: workItemId 없이 제목·제출자 이름·이메일과 함께 등록
 * 파일 자체는 meeting_inputs에 저장한다.
 */

export type Contribution = {
  id: string
  meetingId: string
  workItemId: string | null
  title: string
  submitterName: string
  submitterEmail: string
  inputId: string
  fileName: string
  createdAt: string
  /** 올린 순서대로 붙는 기고서 번호(예: "N590"). 시작 번호가 없으면 null */
  number: string | null
}

type Row = Record<string, unknown>

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const rowTo = (r: Row): Contribution => ({
  id: String(r.id),
  meetingId: String(r.meeting_id),
  workItemId: r.work_item_id ? String(r.work_item_id) : null,
  title: String(r.title),
  submitterName: String(r.submitter_name),
  submitterEmail: String(r.submitter_email),
  inputId: String(r.input_id),
  fileName: String(r.original_name ?? ""),
  createdAt: String(r.created_at),
  number: null,
})

const startNumber = (raw: string | undefined) => { const m = (raw ?? "").match(/(\d+)/); return m ? Number(m[1]) : null }

export function listContributions(meetingId: string): Contribution[] {
  const start = startNumber(getMeeting(meetingId).contributionStartNo)
  const rows = getDb()
    .prepare(
      `SELECT c.*, i.original_name FROM meeting_contributions c JOIN meeting_inputs i ON i.id = c.input_id
       WHERE c.meeting_id = ? ORDER BY c.created_at ASC, c.rowid ASC`,
    )
    .all(meetingId) as Row[]
  return rows.map((r, i) => ({ ...rowTo(r), number: start === null ? null : `N${start + i}` }))
}

export function addContribution(
  meetingId: string,
  meta: { workItemId?: unknown; title?: unknown; submitterName?: unknown; submitterEmail?: unknown },
  fileName: string,
  bytes: Uint8Array,
): Contribution {
  getMeeting(meetingId)
  const workItemId = typeof meta.workItemId === "string" && meta.workItemId.trim() ? meta.workItemId.trim() : null
  const title = String(meta.title ?? "").trim().slice(0, 500)
  const submitterName = String(meta.submitterName ?? "").trim().slice(0, 200)
  const submitterEmail = String(meta.submitterEmail ?? "").trim().slice(0, 320)
  if (workItemId) {
    if (!getMeetingWorkItemsOverview(meetingId).items.some((i) => i.id === workItemId)) throw new WorkflowError(404, "Work Item을 찾을 수 없습니다")
  } else if (!title) {
    throw new WorkflowError(400, "문서 제목을 입력하세요")
  }
  if (submitterEmail && !EMAIL_RE.test(submitterEmail)) throw new WorkflowError(400, "제출자 이메일 형식을 확인하세요")
  const input = addInput(meetingId, fileName, bytes, workItemId ? "contribution:work-item" : "contribution:other", { maxBytes: MAX_CONTRIBUTION_BYTES })
  const id = randomUUID()
  getDb()
    .prepare(
      `INSERT INTO meeting_contributions (id, meeting_id, work_item_id, title, submitter_name, submitter_email, input_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, meetingId, workItemId, title, submitterName, submitterEmail, input.id, new Date().toISOString())
  return listContributions(meetingId).find((c) => c.id === id)!
}

export function deleteContribution(meetingId: string, id: string) {
  const r = getDb().prepare("SELECT input_id FROM meeting_contributions WHERE id = ? AND meeting_id = ?").get(id, meetingId) as Row | undefined
  if (!r) throw new WorkflowError(404, "기고서를 찾을 수 없습니다")
  // deleteInput이 기고서 기록도 함께 지운다(진행 중 요청이 쓰는 파일이면 거부).
  deleteInput(meetingId, String(r.input_id))
}

/** 전체 다운로드: 올린 순서대로 번호를 붙여 "N590-원래파일명" 으로 모은 ZIP. */
export function contributionsZip(meetingId: string): { bytes: Uint8Array; fileName: string } {
  const list = listContributions(meetingId)
  if (!list.length) throw new WorkflowError(404, "등록된 기고서가 없습니다")
  if (list.some((c) => !c.number)) throw new WorkflowError(400, "먼저 시작 기고서 번호를 입력하세요")
  const zip = new PizZip()
  for (const c of list) {
    const r = getDb().prepare("SELECT stored_rel_path FROM meeting_inputs WHERE id = ?").get(c.inputId) as Row
    zip.file(`${c.number}-${c.fileName}`, readStored(String(r.stored_rel_path)))
  }
  const bytes = new Uint8Array(zip.generate({ type: "nodebuffer", compression: "DEFLATE" }))
  const name = getMeeting(meetingId).group.trim().replace(/\s+/g, "") || "Contributions"
  return { bytes, fileName: `${name}-Contributions-${list[0].number}-${list[list.length - 1].number}.zip` }
}
