import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { randomUUID } from "node:crypto"

import { mergeAgendaItems } from "./agenda-items.ts"
import { computeOutputAllocation, listContributions } from "./contributions.ts"
import { getDb, transaction } from "./db.ts"
import type { CsvAgendaEntry } from "./docx-links.ts"
import type { Meeting } from "./schemas.ts"
import { meetingGroupType } from "./schemas.ts"
import { DEFAULT_EDITORS_SHEET_NAME, DEFAULT_LIAISON_SHEET_NAME, getEditorsSource, getLiaisonSource, syncLiaisonReps, syncProjectEditors, type EditorsSource, type LiaisonSource } from "./liaison-reps.ts"
import { computeResolutionChecklist } from "./resolution-checklist.ts"
import { getMeeting, updateMeeting, WorkflowError } from "./service.ts"

export const DEFAULT_WORK_ITEMS_SPREADSHEET_URL =
  "https://docs.google.com/spreadsheets/d/1rjzdQPxncGIOAQIJQjcQyzDYMgxnO51X4UfCgHVdTxs/edit?usp=sharing"
export const DEFAULT_WORK_ITEMS_SPREADSHEET_ID = "1rjzdQPxncGIOAQIJQjcQyzDYMgxnO51X4UfCgHVdTxs"
export const DEFAULT_WORK_ITEMS_SHEET_NAME = "work items"

export const WORK_ITEM_CATEGORIES = ["auto", "joint", "active", "pwi", "excluded"] as const
export type WorkItemCategory = (typeof WORK_ITEM_CATEGORIES)[number]
export type ResolvedWorkItemCategory = "joint" | "active" | "pwi" | "excluded"

export const WORK_ITEM_MEETING_STATUSES = ["", "discussed", "agreed", "progressed", "extended", "hold"] as const
export type WorkItemMeetingStatus = (typeof WORK_ITEM_MEETING_STATUSES)[number]

export type Pwi2YearStatus = "over_2y" | "near_2y" | "ok" | "n/a"

export type WorkItemSourceConfig = {
  groupKey: string
  spreadsheetUrl: string
  spreadsheetId: string
  sheetName: string
  syncedAt: string | null
  updatedAt: string | null
}

export type StoredWorkItem = {
  id: string
  groupKey: string
  rowOrder: number
  projectId: string
  reference: string
  shortId: string
  acronym: string
  title: string
  shortTitle: string
  developingCommittee: string
  stage: string
  stageDate: string
  timeframe: string
  targetDate: string
  limitDate: string
  cancellationDate: string
  registrationDate: string
  twoYearDeadline: string
  threeYearDeadline: string
  dueDate: string
  nextPlan: string
  deliverable: string
  latestDoc: string
  projectLink: string
  osdLink: string
  projectEditor: string
  projectLeader: string
  leaders: string[]
  raw: Record<string, string>
  syncedAt: string
}

export type MeetingWorkItemView = StoredWorkItem & {
  categorySetting: WorkItemCategory
  category: ResolvedWorkItemCategory
  pwi2YearStatus: Pwi2YearStatus
  meetingStatus: WorkItemMeetingStatus
  decisionNote: string
  outputNumberExcluded: boolean
}

export type MeetingWorkItemsOverview = {
  source: WorkItemSourceConfig
  assessmentDate: string
  /** 차기 SC 총회 날짜(없으면 빈 값 → 기준일 + 1년으로 판단) */
  nextPlenaryDate: string
  nearDeadlineLimit: string
  /** 리에종 대표 명단(같은 시트의 별도 탭) */
  liaison: LiaisonSource
  /** 프로젝트 에디터 명단(그룹이 맡은 전체 표준, 같은 시트의 별도 탭) */
  editors: EditorsSource
  items: MeetingWorkItemView[]
  counts: {
    total: number
    joint: number
    active: number
    pwi: number
    excluded: number
    over2y: number
    near2y: number
  }
}

type Row = Record<string, unknown>

const now = () => new Date().toISOString()

export function normalizeGroupKey(group?: string | null): string {
  const cleaned = (group ?? "").trim().replace(/\s+/g, " ")
  return cleaned || "WG 7"
}

export function extractSpreadsheetId(urlOrId: string): string {
  const trimmed = urlOrId.trim()
  const match = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]{10,120})/)
  if (match) return match[1]
  if (/^[a-zA-Z0-9-_]{15,120}$/.test(trimmed)) return trimmed
  throw new WorkflowError(400, "유효한 Google Spreadsheet URL 또는 ID를 입력하세요")
}

function normalizeCellDate(val: string): string {
  const trimmed = val.trim()
  if (!trimmed || trimmed === "-") return trimmed || "-"
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed
  const num = Number(trimmed)
  if (Number.isFinite(num) && num > 30000 && num < 80000) {
    const ms = Date.UTC(1899, 11, 30) + Math.round(num) * 86_400_000
    return new Date(ms).toISOString().slice(0, 10)
  }
  return trimmed
}

function stripTitlePrefix(title: string): string {
  return title
    .replace(/^Information technology\s*(?:—|–|--|-)\s*/i, "")
    .replace(/^Telecommunications and information exchange between systems\s*(?:—|–|--|-)\s*/i, "")
    .trim()
}

function normalizeAcronym(acronym: string): string {
  return acronym.trim().replace(/\s*-\s*/g, "-").replace(/\s+/g, " ")
}

function deriveShortId(reference: string): string {
  const cleaned = reference.replace(/^ISO\/IEC\s+/i, "").trim()
  const pwi = cleaned.match(/^PWI\s+(?:TR\s+)?(\d+(?:-\d+)?)/i)
  if (pwi) return `PWI ${pwi[1]}`
  const tr = cleaned.match(/(?:AWI\s+|WD\s+|CD\s+)?TR\s+(\d+(?:-\d+)?)/i)
  if (tr) return `TR ${tr[1]}`
  const std = cleaned.match(/(?:AWI|WD|CD|DIS|FDIS)\s+(\d+(?:-\d+)?)/i)
  if (std) return std[1]
  return cleaned
}

function deriveDeliverable(reference: string): string {
  if (/\bPWI\b/i.test(reference)) return "Study Report"
  if (/\bTR\b/i.test(reference)) return "TR"
  const partMatch = reference.match(/-(\d+)(?:\.\d+)?$/)
  if (partMatch) return `IS (Part ${partMatch[1]})`
  return "IS"
}

function cleanLeaderName(raw: string): string {
  const withoutEmail = raw.replace(/\s*\([^)]*\)\s*/g, " ").trim()
  return withoutEmail.replace(/\s+/g, " ")
}

export function inferWorkItemCategory(item: Pick<StoredWorkItem, "reference" | "stage">): ResolvedWorkItemCategory {
  if (/\b25505\b/i.test(item.reference)) return "joint"
  if (/\bPWI\b/i.test(item.reference) || item.stage.startsWith("0")) return "pwi"
  return "active"
}

/** "도래" 판단 마지막 날: 차기 총회 날짜가 있으면 그 날, 없으면 기준일 + 1년. */
export function nearDeadlineLimit(base: string, nextPlenaryDate = ""): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(nextPlenaryDate) && nextPlenaryDate >= base) return nextPlenaryDate
  return new Date(Date.parse(`${base}T00:00:00Z`) + 365 * 86_400_000).toISOString().slice(0, 10)
}

export function computePwi2YearStatus(
  category: ResolvedWorkItemCategory,
  twoYearDeadline: string,
  assessmentDate: string,
  nextPlenaryDate = "",
): Pwi2YearStatus {
  if (category !== "pwi" || !/^\d{4}-\d{2}-\d{2}$/.test(twoYearDeadline)) return "n/a"
  const base = /^\d{4}-\d{2}-\d{2}$/.test(assessmentDate) ? assessmentDate : new Date().toISOString().slice(0, 10)
  if (twoYearDeadline < base) return "over_2y"
  if (twoYearDeadline <= nearDeadlineLimit(base, nextPlenaryDate)) return "near_2y"
  return "ok"
}

export function parseSheetValuesToWorkItems(
  values: string[][],
  groupKey: string,
  syncedAt = now(),
): StoredWorkItem[] {
  if (!values || values.length === 0) return []
  let headerIdx = values.findIndex((row) =>
    row.some((c) => /^reference$/i.test(String(c ?? "").trim())) &&
    row.some((c) => /^document title$/i.test(String(c ?? "").trim())),
  )
  if (headerIdx < 0) headerIdx = 0
  const headers = values[headerIdx].map((h) => String(h ?? "").trim())
  const colIndex = new Map<string, number>()
  headers.forEach((h, idx) => {
    const key = h.toLowerCase()
    if (key && !colIndex.has(key)) colIndex.set(key, idx)
  })
  const leadersStartCol = colIndex.get("project leaders") ?? -1
  const getCell = (row: string[], name: string): string => {
    const idx = colIndex.get(name.toLowerCase())
    if (idx === undefined || idx < 0 || idx >= row.length) return ""
    return String(row[idx] ?? "").trim()
  }

  const items: StoredWorkItem[] = []
  for (let r = headerIdx + 1; r < values.length; r++) {
    const row = values[r]
    if (!row || row.length === 0) continue
    const reference = getCell(row, "Reference")
    const title = getCell(row, "Document title")
    if (!reference && !title) continue
    const projectId = getCell(row, "Project ID").replace(/\.0$/, "")
    const acronym = normalizeAcronym(getCell(row, "Acronym"))
    const stage = getCell(row, "Current stage") || "00.00"
    const leaders: string[] = []
    if (leadersStartCol >= 0) {
      for (let c = leadersStartCol; c < row.length; c++) {
        const v = String(row[c] ?? "").trim()
        if (v && v !== "-") leaders.push(v)
      }
    }
    const fallbackLeader = getCell(row, "Project leader") || getCell(row, "Main Editor") || getCell(row, "Project Editor")
    const primaryLeader = leaders[0] ? cleanLeaderName(leaders[0]) : cleanLeaderName(fallbackLeader)
    const raw: Record<string, string> = {}
    headers.forEach((h, idx) => {
      if (h) raw[h] = String(row[idx] ?? "").trim()
    })

    const id = `${groupKey}:${reference || projectId || r}`
    items.push({
      id,
      groupKey,
      rowOrder: items.length + 1,
      projectId,
      reference,
      shortId: deriveShortId(reference),
      acronym,
      title,
      shortTitle: stripTitlePrefix(title),
      developingCommittee: getCell(row, "Developing committee"),
      stage,
      stageDate: normalizeCellDate(getCell(row, "Stage date")),
      timeframe: getCell(row, "Timeframe") || "-",
      targetDate: normalizeCellDate(getCell(row, "Target date")),
      limitDate: normalizeCellDate(getCell(row, "Limit date")),
      cancellationDate: normalizeCellDate(getCell(row, "Cancellation date")),
      registrationDate: normalizeCellDate(getCell(row, "Registration date")),
      twoYearDeadline: normalizeCellDate(getCell(row, "2 Year Deadline")),
      threeYearDeadline: normalizeCellDate(getCell(row, "3 Year Deadline")),
      dueDate: normalizeCellDate(getCell(row, "Due Date")),
      nextPlan: getCell(row, "Next Plan"),
      deliverable: deriveDeliverable(reference),
      latestDoc: getCell(row, "Latest N-Doc") || getCell(row, "Latest Doc") || "-",
      projectLink: getCell(row, "Project Link") || "-",
      osdLink: getCell(row, "OSD") || "-",
      projectEditor: getCell(row, "Project Editor"),
      projectLeader: primaryLeader,
      leaders,
      raw,
      syncedAt,
    })
  }
  return items
}

function resolveGwsBinary(): string {
  const candidates = [
    process.env.MEETING_WORKFLOW_GWS_BIN,
    path.join(os.homedir(), ".npm-global", "bin", "gws"),
    "/usr/local/bin/gws",
    "gws",
  ].filter((x): x is string => !!x)
  for (const bin of candidates) {
    if (!bin.includes("/") || existsSync(bin)) return bin
  }
  return "gws"
}

function runGwsJson(bin: string, tokenFile: string, args: string[]): Record<string, unknown> {
  const stdout = execFileSync(bin, args, {
    encoding: "utf-8",
    timeout: 20_000,
    env: {
      ...process.env,
      GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE: tokenFile,
    },
  })
  const jsonStart = stdout.indexOf("{")
  if (jsonStart < 0) throw new Error("Google Sheet 응답에서 JSON을 찾을 수 없습니다")
  return JSON.parse(stdout.slice(jsonStart)) as Record<string, unknown>
}

function readRangeValues(bin: string, tokenFile: string, spreadsheetId: string, tabName: string): string[][] {
  const range = `'${tabName.replace(/'/g, "''")}'!A1:AZ200`
  const parsed = runGwsJson(bin, tokenFile, [
    "sheets",
    "spreadsheets",
    "values",
    "get",
    "--params",
    JSON.stringify({ spreadsheetId, range }),
  ]) as { values?: string[][]; error?: { message?: string } }
  if (parsed.error?.message) throw new Error(parsed.error.message)
  return Array.isArray(parsed.values) ? parsed.values : []
}

export function fetchGoogleSheetValues(spreadsheetId: string, sheetName: string): string[][] {
  const tokenFile =
    process.env.MEETING_WORKFLOW_GOOGLE_TOKEN_FILE?.trim() ||
    path.join(os.homedir(), ".hermes", "google_token.json")
  const bin = resolveGwsBinary()
  try {
    return readRangeValues(bin, tokenFile, spreadsheetId, sheetName)
  } catch (firstErr) {
    try {
      const meta = runGwsJson(bin, tokenFile, [
        "sheets",
        "spreadsheets",
        "get",
        "--params",
        JSON.stringify({ spreadsheetId, fields: "sheets.properties.title" }),
      ]) as { sheets?: Array<{ properties?: { title?: string } }> }
      const titles = (meta.sheets ?? [])
        .map((s) => s.properties?.title?.trim())
        .filter((t): t is string => !!t)
      const fallbackTab =
        titles.find((t) => t.toLowerCase() === sheetName.toLowerCase()) ??
        titles.find((t) => /work\s*items/i.test(t)) ??
        titles[0]
      if (fallbackTab && fallbackTab !== sheetName) {
        return readRangeValues(bin, tokenFile, spreadsheetId, fallbackTab)
      }
    } catch {
      // ignore metadata fallback error and surface original error
    }
    const msg = firstErr instanceof Error ? firstErr.message : String(firstErr)
    throw new WorkflowError(502, `Google Sheet 읽기 실패 (${sheetName}): ${msg.slice(0, 300)}`)
  }
}

export function getWorkItemSource(groupKey: string): WorkItemSourceConfig {
  const db = getDb()
  const r = db.prepare("SELECT * FROM work_item_sources WHERE group_key = ?").get(groupKey) as Row | undefined
  if (!r) {
    return {
      groupKey,
      spreadsheetUrl: DEFAULT_WORK_ITEMS_SPREADSHEET_URL,
      spreadsheetId: DEFAULT_WORK_ITEMS_SPREADSHEET_ID,
      sheetName: DEFAULT_WORK_ITEMS_SHEET_NAME,
      syncedAt: null,
      updatedAt: null,
    }
  }
  return {
    groupKey: String(r.group_key),
    spreadsheetUrl: String(r.spreadsheet_url),
    spreadsheetId: String(r.spreadsheet_id),
    sheetName: String(r.sheet_name),
    syncedAt: r.synced_at ? String(r.synced_at) : null,
    updatedAt: r.updated_at ? String(r.updated_at) : null,
  }
}

function rowToStoredWorkItem(r: Row): StoredWorkItem {
  return {
    id: String(r.id),
    groupKey: String(r.group_key),
    rowOrder: Number(r.row_order),
    projectId: String(r.project_id),
    reference: String(r.reference),
    shortId: String(r.short_id),
    acronym: String(r.acronym),
    title: String(r.title),
    shortTitle: String(r.short_title),
    developingCommittee: String(r.developing_committee),
    stage: String(r.stage),
    stageDate: String(r.stage_date),
    timeframe: String(r.timeframe),
    targetDate: String(r.target_date),
    limitDate: String(r.limit_date),
    cancellationDate: String(r.cancellation_date),
    registrationDate: String(r.registration_date),
    twoYearDeadline: String(r.two_year_deadline),
    threeYearDeadline: String(r.three_year_deadline),
    dueDate: String(r.due_date),
    nextPlan: String(r.next_plan),
    deliverable: String(r.deliverable),
    latestDoc: String(r.latest_doc),
    projectLink: String(r.project_link),
    osdLink: String(r.osd_link),
    projectEditor: String(r.project_editor),
    projectLeader: String(r.project_leader),
    leaders: JSON.parse(String(r.leaders_json || "[]")),
    raw: JSON.parse(String(r.raw_json || "{}")),
    syncedAt: String(r.synced_at),
  }
}

export function getMeetingWorkItemsOverview(meetingId: string): MeetingWorkItemsOverview {
  const meeting = getMeeting(meetingId)
  const groupKey = normalizeGroupKey(meeting.group)
  const source = getWorkItemSource(groupKey)
  const db = getDb()
  const stored = (db
    .prepare("SELECT * FROM work_items WHERE group_key = ? ORDER BY row_order ASC")
    .all(groupKey) as Row[]).map(rowToStoredWorkItem)
  const overlays = new Map<string, { category: WorkItemCategory; status: WorkItemMeetingStatus; decisionNote: string; outputNumberExcluded: boolean }>()
  for (const r of db.prepare("SELECT * FROM meeting_work_items WHERE meeting_id = ?").all(meetingId) as Row[]) {
    overlays.set(String(r.work_item_id), {
      category: (WORK_ITEM_CATEGORIES as readonly string[]).includes(String(r.category))
        ? (String(r.category) as WorkItemCategory)
        : "auto",
      status: (WORK_ITEM_MEETING_STATUSES as readonly string[]).includes(String(r.status))
        ? (String(r.status) as WorkItemMeetingStatus)
        : "",
      decisionNote: String(r.decision_note ?? ""),
      outputNumberExcluded: r.output_number_excluded === 1,
    })
  }
  const assessmentDate = meeting.startDate || new Date().toISOString().slice(0, 10)

  const counts = { total: stored.length, joint: 0, active: 0, pwi: 0, excluded: 0, over2y: 0, near2y: 0 }
  const items: MeetingWorkItemView[] = stored.map((item) => {
    const ov = overlays.get(item.id)
    const categorySetting = ov?.category ?? "auto"
    const category: ResolvedWorkItemCategory =
      categorySetting === "auto" ? inferWorkItemCategory(item) : categorySetting
    const pwi2YearStatus = computePwi2YearStatus(category, item.twoYearDeadline, assessmentDate, meeting.nextPlenaryDate)
    counts[category]++
    if (pwi2YearStatus === "over_2y") counts.over2y++
    if (pwi2YearStatus === "near_2y") counts.near2y++
    return {
      ...item,
      categorySetting,
      category,
      pwi2YearStatus,
      meetingStatus: ov?.status ?? "",
      decisionNote: ov?.decisionNote ?? "",
      outputNumberExcluded: ov?.outputNumberExcluded ?? false,
    }
  })

  return { source, assessmentDate, nextPlenaryDate: meeting.nextPlenaryDate || "", nearDeadlineLimit: nearDeadlineLimit(assessmentDate, meeting.nextPlenaryDate), liaison: getLiaisonSource(normalizeGroupKey(meeting.group)), editors: getEditorsSource(normalizeGroupKey(meeting.group)), items, counts }
}

export function syncWorkItemsFromSheet(
  meetingId: string,
  opts: {
    spreadsheetUrl?: string
    sheetName?: string
    /** 리에종 대표 탭 이름(기본 "Liaison Reps") */
    liaisonSheetName?: string
    /** 프로젝트 에디터 탭 이름(기본 "Project Editors") */
    editorsSheetName?: string
    fetcher?: (spreadsheetId: string, sheetName: string) => string[][]
  } = {},
): MeetingWorkItemsOverview {
  const meeting = getMeeting(meetingId)
  const groupKey = normalizeGroupKey(meeting.group)
  const existingSource = getWorkItemSource(groupKey)
  const spreadsheetUrl = (opts.spreadsheetUrl ?? existingSource.spreadsheetUrl).trim() || DEFAULT_WORK_ITEMS_SPREADSHEET_URL
  const spreadsheetId = extractSpreadsheetId(spreadsheetUrl)
  const sheetName = (opts.sheetName ?? existingSource.sheetName).trim() || DEFAULT_WORK_ITEMS_SHEET_NAME
  const fetcher = opts.fetcher ?? fetchGoogleSheetValues
  const values = fetcher(spreadsheetId, sheetName)
  const ts = now()
  const parsed = parseSheetValuesToWorkItems(values, groupKey, ts)
  if (parsed.length === 0) {
    throw new WorkflowError(400, `시트(${sheetName})에서 유효한 Work Item 행을 찾지 못했습니다`)
  }

  const db = getDb()
  transaction(db, () => {
    db.prepare(
      `INSERT INTO work_item_sources (group_key, spreadsheet_url, spreadsheet_id, sheet_name, synced_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(group_key) DO UPDATE SET
         spreadsheet_url = excluded.spreadsheet_url,
         spreadsheet_id = excluded.spreadsheet_id,
         sheet_name = excluded.sheet_name,
         synced_at = excluded.synced_at,
         updated_at = excluded.updated_at`,
    ).run(groupKey, spreadsheetUrl, spreadsheetId, sheetName, ts, ts)

    db.prepare("DELETE FROM work_items WHERE group_key = ?").run(groupKey)
    const insert = db.prepare(
      `INSERT INTO work_items (
         id, group_key, row_order, project_id, reference, short_id, acronym, title, short_title,
         developing_committee, stage, stage_date, timeframe, target_date, limit_date, cancellation_date,
         registration_date, two_year_deadline, three_year_deadline, due_date, next_plan, deliverable,
         latest_doc, project_link, osd_link, project_editor, project_leader, leaders_json, raw_json, synced_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    for (const item of parsed) {
      insert.run(
        item.id,
        item.groupKey,
        item.rowOrder,
        item.projectId,
        item.reference,
        item.shortId,
        item.acronym,
        item.title,
        item.shortTitle,
        item.developingCommittee,
        item.stage,
        item.stageDate,
        item.timeframe,
        item.targetDate,
        item.limitDate,
        item.cancellationDate,
        item.registrationDate,
        item.twoYearDeadline,
        item.threeYearDeadline,
        item.dueDate,
        item.nextPlan,
        item.deliverable,
        item.latestDoc,
        item.projectLink,
        item.osdLink,
        item.projectEditor,
        item.projectLeader,
        JSON.stringify(item.leaders),
        JSON.stringify(item.raw),
        item.syncedAt,
      )
    }
  })

  // 같은 시트의 리에종 대표 탭(없거나 형식이 달라도 Work Items 불러오기는 그대로 성공)
  const liaisonSheetName = (opts.liaisonSheetName ?? getLiaisonSource(groupKey).sheetName).trim() || DEFAULT_LIAISON_SHEET_NAME
  syncLiaisonReps(groupKey, liaisonSheetName, () => fetcher(spreadsheetId, liaisonSheetName), ts)
  const editorsSheetName = (opts.editorsSheetName ?? getEditorsSource(groupKey).sheetName).trim() || DEFAULT_EDITORS_SHEET_NAME
  syncProjectEditors(groupKey, editorsSheetName, () => fetcher(spreadsheetId, editorsSheetName), ts)

  return getMeetingWorkItemsOverview(meetingId)
}

export function updateMeetingWorkItem(
  meetingId: string,
  workItemId: string,
  patch: { category?: unknown; status?: unknown; decisionNote?: unknown; outputNumberExcluded?: unknown },
): MeetingWorkItemsOverview {
  const db = getDb()
  transaction(db, () => {
    const meeting = getMeeting(meetingId)
    const existing = db
      .prepare("SELECT * FROM meeting_work_items WHERE meeting_id = ? AND work_item_id = ?")
      .get(meetingId, workItemId) as Row | undefined

    const category =
      patch.category !== undefined
        ? String(patch.category)
        : String(existing?.category ?? "auto")
    if (!(WORK_ITEM_CATEGORIES as readonly string[]).includes(category)) {
      throw new WorkflowError(400, "유효하지 않은 안건 구분입니다")
    }

    const status =
      patch.status !== undefined
        ? String(patch.status)
        : String(existing?.status ?? "")
    if (!(WORK_ITEM_MEETING_STATUSES as readonly string[]).includes(status)) {
      throw new WorkflowError(400, "유효하지 않은 회의 상태입니다")
    }

    const decisionNote =
      patch.decisionNote !== undefined
        ? String(patch.decisionNote).trim().slice(0, 4000)
        : String(existing?.decision_note ?? "")

    const excluded = patch.outputNumberExcluded ?? (existing?.output_number_excluded === 1)
    if (patch.outputNumberExcluded !== undefined) {
      if (typeof patch.outputNumberExcluded !== "boolean") throw new WorkflowError(400, "산출문서 번호 제외 값은 true 또는 false여야 합니다.")
      if (excluded !== (existing?.output_number_excluded === 1) && meeting.outputNumbersLocked) {
        throw new WorkflowError(409, "번호 제외를 변경하려면 결과문서 번호 고정을 먼저 풀어 주세요.")
      }
      if (!db.prepare("SELECT 1 FROM work_items WHERE group_key = ? AND id = ?").get(normalizeGroupKey(meeting.group), workItemId)) {
        throw new WorkflowError(404, "Work Item을 찾을 수 없습니다")
      }
    }

    db.prepare(
      `INSERT INTO meeting_work_items (meeting_id, work_item_id, category, status, decision_note, output_number_excluded, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(meeting_id, work_item_id) DO UPDATE SET
         category = excluded.category,
         status = excluded.status,
         decision_note = excluded.decision_note,
         output_number_excluded = excluded.output_number_excluded,
         updated_at = excluded.updated_at`,
    ).run(meetingId, workItemId, category, status, decisionNote, Number(excluded), now())
  })

  return getMeetingWorkItemsOverview(meetingId)
}

export function syncAgendaItemsFromWorkItems(meetingId: string): {
  meeting: Meeting
  addedCount: number
  updatedCount: number
} {
  const overview = getMeetingWorkItemsOverview(meetingId)
  const entries: CsvAgendaEntry[] = overview.items
    .filter((i) => i.category !== "excluded")
    .map((item) => ({
      number: item.shortId,
      title: `${item.shortTitle}${item.acronym ? ` (${item.acronym})` : ""}`,
    }))

  const meeting = getMeeting(meetingId)
  if (entries.length === 0) return { meeting, addedCount: 0, updatedCount: 0 }
  const { items, addedCount, updatedCount } = mergeAgendaItems(meeting.agendaItems, entries, randomUUID)
  if (addedCount === 0 && updatedCount === 0) return { meeting, addedCount: 0, updatedCount: 0 }
  return {
    meeting: updateMeeting(meetingId, { agendaItems: items }, meeting.version),
    addedCount,
    updatedCount,
  }
}

export function buildHermesWorkItemsPayload(
  meetingId: string,
  opts?: { autoSync?: boolean },
) {
  // AG·AHG는 Work Item이 없다.
  if (meetingGroupType(getMeeting(meetingId)) !== "WG") return null
  let overview = getMeetingWorkItemsOverview(meetingId)
  // Work Items 시트를 설정(동기화)한 적 있는 그룹만 자동 동기화한다. AG·AHG처럼 Work Item이 없는 그룹은 건너뜀.
  const sheetConfigured = !!getDb().prepare("SELECT 1 FROM work_item_sources WHERE group_key = ?").get(normalizeGroupKey(getMeeting(meetingId).group))
  const shouldAutoSync = (opts?.autoSync ?? !process.env.VITEST) && sheetConfigured
  if (overview.items.length === 0 && shouldAutoSync) {
    try {
      syncWorkItemsFromSheet(meetingId)
      overview = getMeetingWorkItemsOverview(meetingId)
    } catch {
      // Ignore auto-sync errors (e.g. offline test environments)
    }
  }
  const activeItems = overview.items.filter((i) => i.category !== "excluded")
  if (activeItems.length === 0) return null
  const inputContribs = listContributions(meetingId, "input")
  const { outputs: outputDocs, byWorkItem: outputNumbersByWorkItem } = computeOutputAllocation(meetingId)
  const meeting = getMeeting(meetingId)
  const resolutionChecklist = computeResolutionChecklist({
    meeting,
    items: activeItems,
    inputs: inputContribs,
    outputs: outputDocs,
    outputNumbersByWorkItem,
    editors: overview.editors,
    liaison: overview.liaison,
  })
  return {
    sourceSpreadsheetUrl: overview.source.spreadsheetUrl,
    sheetName: overview.source.sheetName,
    syncedAt: overview.source.syncedAt,
    assessmentDate: overview.assessmentDate,
    liaisonRepresentatives: overview.liaison.reps,
    projectEditorRegistry: overview.editors.editors,
    resolutionChecklist,
    nextPlenaryDate: overview.nextPlenaryDate || null,
    nearDeadlineRule: overview.nextPlenaryDate ? `near_2y = 2-year deadline on or before the next plenary (${overview.nextPlenaryDate})` : `near_2y = 2-year deadline within one year of the assessment date (until ${overview.nearDeadlineLimit}); next plenary date not set`,
    items: activeItems.map((i) => ({
      reference: i.reference,
      shortId: i.shortId,
      projectId: i.projectId,
      acronym: i.acronym,
      title: i.title,
      shortTitle: i.shortTitle,
      category: i.category,
      stage: i.stage,
      timeframe: i.timeframe,
      targetDate: i.targetDate,
      limitDate: i.limitDate,
      twoYearDeadline: i.twoYearDeadline,
      threeYearDeadline: i.threeYearDeadline,
      dueDate: i.dueDate,
      pwi2YearStatus: i.pwi2YearStatus,
      nextPlan: i.nextPlan,
      deliverable: i.deliverable,
      latestDoc: i.latestDoc,
      projectLink: i.projectLink,
      osdLink: i.osdLink,
      leader: i.projectLeader,
      leaders: i.leaders,
      editor: i.projectEditor,
      meetingStatus: i.meetingStatus,
      decisionNote: i.decisionNote,
      inputContributions: inputContribs
        .filter((c) => c.workItemId === i.id)
        .map((c) => ({ number: c.number, fileName: c.fileName, title: c.title, submitterName: c.submitterName, submitterEmail: c.submitterEmail, decisionNote: c.decisionNote })),
      assignedOutputNumbers: outputNumbersByWorkItem[i.id] ?? [],
      outputNumberExcluded: i.outputNumberExcluded,
      outputDocuments: outputDocs
        .filter((c) => c.workItemId === i.id)
        .map((c) => ({ number: c.number, fileName: c.fileName, title: c.title })),
      raw: i.raw,
    })),
    otherInputContributions: inputContribs
      .filter((c) => !c.workItemId)
      .map((c) => ({ number: c.number, fileName: c.fileName, title: c.title, submitterName: c.submitterName, submitterEmail: c.submitterEmail, decisionNote: c.decisionNote })),
    otherOutputDocuments: outputDocs
      .filter((c) => !c.workItemId)
      .map((c) => ({ number: c.number, fileName: c.fileName, title: c.title })),
  }
}

/**
 * AG·AHG 회의 또는 Work Items 시트가 아직 없는 회의에서 Minutes 탭의 결의 체크리스트와
 * 그 밖의 기고서·결과문서를 Hermes(Minutes/Recommendations/Resolutions)에 전달하기 위한 payload.
 */
export function buildHermesChecklistPayload(meetingId: string) {
  const meeting = getMeeting(meetingId)
  const groupKey = normalizeGroupKey(meeting.group)
  const liaison = getLiaisonSource(groupKey)
  const inputContribs = listContributions(meetingId, "input")
  const { outputs: outputDocs } = computeOutputAllocation(meetingId)
  const resolutionChecklist = computeResolutionChecklist({
    meeting,
    inputs: inputContribs,
    outputs: outputDocs,
    liaison,
  })
  return {
    liaisonRepresentatives: liaison.reps,
    resolutionChecklist,
    otherInputContributions: inputContribs
      .filter((c) => !c.workItemId)
      .map((c) => ({ number: c.number, fileName: c.fileName, title: c.title, submitterName: c.submitterName, submitterEmail: c.submitterEmail, decisionNote: c.decisionNote })),
    otherOutputDocuments: outputDocs
      .filter((c) => !c.workItemId)
      .map((c) => ({ number: c.number, fileName: c.fileName, title: c.title })),
  }
}
