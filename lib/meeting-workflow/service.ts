import { randomUUID } from "node:crypto"
import { mergeAgendaItems } from "./agenda-items.ts"
import { getDb } from "./db.ts"
import { extractCsvAgendaItems } from "./docx-links.ts"
import { DEFAULT_MEETING_END_TIME, DEFAULT_MEETING_START_TIME, MEETING_DECISION_FIELDS, meetingInputSchema, type MeetingDecisionKey, zodIssues, type Issue, type Meeting } from "./schemas.ts"

export class WorkflowError extends Error {
  constructor(
    public status: number,
    message: string,
    public issues: Issue[] = [],
  ) {
    super(message)
  }
}

const now = () => new Date().toISOString()

type Row = Record<string, unknown>

function rowToMeeting(row: Row): Meeting {
  const fields = JSON.parse(String(row.data)) as Omit<Meeting, "id" | "version" | "createdAt" | "updatedAt">
  return {
    ...fields,
    ...meetingInputSchema.parse(fields),
    id: String(row.id),
    version: Number(row.version),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }
}

function parseOrThrow<T>(schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: import("zod").ZodError } }, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new WorkflowError(400, "입력값을 확인하세요", zodIssues(parsed.error))
  return parsed.data
}

// ---------------- meetings ----------------

export function createMeeting(input: unknown): Meeting {
  const raw = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : null
  const withDefaults = raw
    ? {
        ...raw,
        ...(raw.startTime === undefined ? { startTime: DEFAULT_MEETING_START_TIME } : {}),
        ...(raw.endTime === undefined ? { endTime: DEFAULT_MEETING_END_TIME } : {}),
      }
    : input
  const fields = parseOrThrow(meetingInputSchema, withDefaults)
  const db = getDb()
  const id = randomUUID()
  const ts = now()
  db.prepare("INSERT INTO meetings (id, data, version, created_at, updated_at) VALUES (?, ?, 1, ?, ?)").run(id, JSON.stringify(fields), ts, ts)
  return getMeeting(id)
}

export function getMeeting(id: string): Meeting {
  const row = getDb().prepare("SELECT * FROM meetings WHERE id = ?").get(id) as Row | undefined
  if (!row) throw new WorkflowError(404, "회의를 찾을 수 없습니다")
  return rowToMeeting(row)
}

export function updateMeeting(id: string, input: unknown, expectedVersion: number): Meeting {
  const { id: _id, version: _version, createdAt: _created, updatedAt: _updated, ...existing } = getMeeting(id)
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new WorkflowError(400, "회의 정보를 입력하세요")
  const fields = { ...existing, ...parseOrThrow(meetingInputSchema, { ...existing, ...input }) }
  const res = getDb()
    .prepare("UPDATE meetings SET data = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ?")
    .run(JSON.stringify(fields), now(), id, expectedVersion)
  if (Number(res.changes) !== 1) throw new WorkflowError(409, "다른 곳에서 먼저 수정되었습니다. 새로고침 후 다시 시도하세요.")
  return getMeeting(id)
}

export function listMeetings(): Meeting[] {
  return (getDb().prepare("SELECT * FROM meetings ORDER BY updated_at DESC").all() as Row[]).map(rowToMeeting)
}

/** 업로드된 CSV 텍스트 목록에서 기고서 안건을 추출해 회의의 `agendaItems`에 반영한다. */
export function syncAgendaItemsFromCsv(meetingId: string, csvTexts: string[]): { meeting: Meeting; addedCount: number; updatedCount: number } {
  const meeting = getMeeting(meetingId)
  const entries = csvTexts.flatMap((t) => extractCsvAgendaItems(t, { group: meeting.group }))
  if (entries.length === 0) return { meeting, addedCount: 0, updatedCount: 0 }
  const { items, addedCount, updatedCount } = mergeAgendaItems(meeting.agendaItems, entries, randomUUID)
  if (addedCount === 0 && updatedCount === 0) return { meeting, addedCount: 0, updatedCount: 0 }
  return { meeting: updateMeeting(meetingId, { agendaItems: items }, meeting.version), addedCount, updatedCount }
}

/** Meeting Minutes 탭: 기고서(안건) 하나의 논의 내용·Output N-Doc만 저장한다. 다른 편집과 겹치면 최신 회의 정보로 다시 시도한다. */
export function updateAgendaNote(meetingId: string, itemId: string, patch: { discussion?: unknown; outputDocs?: unknown }): Meeting {
  for (let attempt = 0; attempt < 3; attempt++) {
    const meeting = getMeeting(meetingId)
    if (!meeting.agendaItems.some((a) => a.id === itemId)) throw new WorkflowError(404, "안건을 찾을 수 없습니다")
    const agendaItems = meeting.agendaItems.map((a) => a.id !== itemId ? a : {
      ...a,
      ...(patch.discussion !== undefined ? { discussion: String(patch.discussion) } : {}),
      ...(patch.outputDocs !== undefined ? { outputDocs: String(patch.outputDocs).trim() } : {}),
    })
    try {
      return updateMeeting(meetingId, { agendaItems }, meeting.version)
    } catch (error) {
      if (!(error instanceof WorkflowError) || error.status !== 409 || attempt === 2) throw error
    }
  }
  throw new WorkflowError(409, "저장하지 못했습니다. 다시 시도하세요.")
}

/** Meeting Minutes 탭 "기고서 외 결정" 한 칸 저장(다른 편집과 겹치면 최신 회의 정보로 다시 시도). */
export function updateMeetingDecision(meetingId: string, key: unknown, value: unknown): Meeting {
  if (!MEETING_DECISION_FIELDS.some((f) => f.key === key)) throw new WorkflowError(400, "알 수 없는 결정 항목입니다")
  for (let attempt = 0; attempt < 3; attempt++) {
    const meeting = getMeeting(meetingId)
    const meetingDecisions = { ...(meeting.meetingDecisions ?? {}), [key as MeetingDecisionKey]: String(value ?? "") }
    try {
      return updateMeeting(meetingId, { meetingDecisions }, meeting.version)
    } catch (error) {
      if (!(error instanceof WorkflowError) || error.status !== 409 || attempt === 2) throw error
    }
  }
  throw new WorkflowError(409, "저장하지 못했습니다. 다시 시도하세요.")
}
