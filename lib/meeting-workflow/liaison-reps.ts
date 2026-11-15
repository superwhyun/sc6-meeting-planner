import { getDb, transaction } from "./db.ts"

/**
 * 리에종 대표 명단(Name · Liaison to · Topic & Notes).
 * Work Items와 같은 구글 시트의 별도 탭(기본 "Liaison Reps")에서 읽어 그룹별로 저장한다.
 * 결의 "Appointment / Confirmation of Liaison Representatives" 표의 원본이다.
 */

export const DEFAULT_LIAISON_SHEET_NAME = "Liaison Reps"

export type LiaisonRep = { name: string; liaisonTo: string; topic: string }
export type LiaisonSource = { sheetName: string; syncedAt: string | null; error: string; reps: LiaisonRep[] }

type Row = Record<string, unknown>

const norm = (s: unknown) => String(s ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()

/** 시트 값에서 리에종 대표 행을 뽑는다. 머리글은 Name / Liaison to / Topic(& Notes) 열을 찾는다(대소문자·기호 무시). */
export function parseLiaisonRows(values: string[][]): LiaisonRep[] {
  const headerIdx = values.findIndex((row) => row.some((c) => norm(c) === "name") && row.some((c) => norm(c).startsWith("liaison")))
  if (headerIdx < 0) throw new Error("머리글(Name, Liaison to)을 찾지 못했습니다")
  const header = values[headerIdx].map(norm)
  const col = (pred: (h: string) => boolean) => header.findIndex(pred)
  const nameCol = col((h) => h === "name")
  const toCol = col((h) => h.startsWith("liaison"))
  const topicCol = col((h) => h.startsWith("topic") || h === "notes")
  const reps: LiaisonRep[] = []
  for (const row of values.slice(headerIdx + 1)) {
    const name = String(row[nameCol] ?? "").trim()
    const liaisonTo = String(row[toCol] ?? "").trim()
    if (!name && !liaisonTo) continue
    reps.push({ name, liaisonTo, topic: topicCol >= 0 ? String(row[topicCol] ?? "").trim() : "" })
  }
  return reps
}

/** 탭을 읽어 저장한다. 실패해도 예외를 던지지 않고 오류를 기록한다(Work Items 불러오기는 계속). */
export function syncLiaisonReps(groupKey: string, sheetName: string, fetch: () => string[][], ts: string): { count: number; error: string } {
  const db = getDb()
  let reps: LiaisonRep[] = []
  let error = ""
  try {
    reps = parseLiaisonRows(fetch())
  } catch (e) {
    error = e instanceof Error ? e.message : String(e)
  }
  transaction(db, () => {
    db.prepare("UPDATE work_item_sources SET liaison_sheet_name = ?, liaison_error = ?, liaison_synced_at = ? WHERE group_key = ?").run(sheetName, error.slice(0, 500), error ? null : ts, groupKey)
    if (error) return
    db.prepare("DELETE FROM liaison_reps WHERE group_key = ?").run(groupKey)
    const ins = db.prepare("INSERT INTO liaison_reps (group_key, row_order, name, liaison_to, topic, raw_json) VALUES (?, ?, ?, ?, ?, ?)")
    reps.forEach((r, i) => ins.run(groupKey, i + 1, r.name, r.liaisonTo, r.topic, JSON.stringify(r)))
  })
  return { count: reps.length, error }
}

export function getLiaisonSource(groupKey: string): LiaisonSource {
  const db = getDb()
  const src = db.prepare("SELECT liaison_sheet_name, liaison_synced_at, liaison_error FROM work_item_sources WHERE group_key = ?").get(groupKey) as Row | undefined
  const reps = (db.prepare("SELECT name, liaison_to, topic FROM liaison_reps WHERE group_key = ? ORDER BY row_order").all(groupKey) as Row[]).map((r) => ({ name: String(r.name), liaisonTo: String(r.liaison_to), topic: String(r.topic) }))
  return {
    sheetName: src ? String(src.liaison_sheet_name || DEFAULT_LIAISON_SHEET_NAME) : DEFAULT_LIAISON_SHEET_NAME,
    syncedAt: src?.liaison_synced_at ? String(src.liaison_synced_at) : null,
    error: src ? String(src.liaison_error ?? "") : "",
    reps,
  }
}

// ---------------------------------------------------------------- project editors

export const DEFAULT_EDITORS_SHEET_NAME = "Project Editors"

export type ProjectEditor = { designation: string; name: string; title: string }
export type EditorsSource = { sheetName: string; syncedAt: string | null; error: string; editors: ProjectEditor[] }

/** 머리글 Designation / Name(Project Editor) / Title(Abbreviated Title) 열을 찾는다. 한 칸에 여러 줄 이름이 있어도 그대로 둔다. */
export function parseEditorRows(values: string[][]): ProjectEditor[] {
  const headerIdx = values.findIndex((row) => row.some((c) => norm(c) === "designation") && row.some((c) => /^(name|project editor)/.test(norm(c))))
  if (headerIdx < 0) throw new Error("머리글(Designation, Name)을 찾지 못했습니다")
  const header = values[headerIdx].map(norm)
  const desCol = header.findIndex((h) => h === "designation")
  const nameCol = header.findIndex((h) => /^(name|project editor)/.test(h))
  const titleCol = header.findIndex((h) => /title/.test(h))
  const out: ProjectEditor[] = []
  for (const row of values.slice(headerIdx + 1)) {
    const designation = String(row[desCol] ?? "").trim()
    const name = String(row[nameCol] ?? "").trim()
    if (!designation && !name) continue
    out.push({ designation, name, title: titleCol >= 0 ? String(row[titleCol] ?? "").trim() : "" })
  }
  return out
}

export function syncProjectEditors(groupKey: string, sheetName: string, fetch: () => string[][], ts: string): { count: number; error: string } {
  const db = getDb()
  let editors: ProjectEditor[] = []
  let error = ""
  try {
    editors = parseEditorRows(fetch())
  } catch (e) {
    error = e instanceof Error ? e.message : String(e)
  }
  transaction(db, () => {
    db.prepare("UPDATE work_item_sources SET editors_sheet_name = ?, editors_error = ?, editors_synced_at = ? WHERE group_key = ?").run(sheetName, error.slice(0, 500), error ? null : ts, groupKey)
    if (error) return
    db.prepare("DELETE FROM project_editors WHERE group_key = ?").run(groupKey)
    const ins = db.prepare("INSERT INTO project_editors (group_key, row_order, designation, name, title) VALUES (?, ?, ?, ?, ?)")
    editors.forEach((r, i) => ins.run(groupKey, i + 1, r.designation, r.name, r.title))
  })
  return { count: editors.length, error }
}

export function getEditorsSource(groupKey: string): EditorsSource {
  const db = getDb()
  const src = db.prepare("SELECT editors_sheet_name, editors_synced_at, editors_error FROM work_item_sources WHERE group_key = ?").get(groupKey) as Row | undefined
  const editors = (db.prepare("SELECT designation, name, title FROM project_editors WHERE group_key = ? ORDER BY row_order").all(groupKey) as Row[]).map((r) => ({ designation: String(r.designation), name: String(r.name), title: String(r.title) }))
  return {
    sheetName: src ? String(src.editors_sheet_name || DEFAULT_EDITORS_SHEET_NAME) : DEFAULT_EDITORS_SHEET_NAME,
    syncedAt: src?.editors_synced_at ? String(src.editors_synced_at) : null,
    error: src ? String(src.editors_error ?? "") : "",
    editors,
  }
}
