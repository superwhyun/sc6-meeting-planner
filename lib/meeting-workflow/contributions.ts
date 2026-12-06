import { randomUUID } from "node:crypto"

import PizZip from "pizzip"

import { addInput, deleteInput } from "./agent/jobs.ts"
import { CONTRIBUTION_EXTS, MAX_CONTRIBUTION_BYTES } from "./file-limits.ts"
import { readStored } from "./storage.ts"
import { getDb, transaction } from "./db.ts"
import type { Meeting } from "./schemas.ts"
import { getMeeting, updateMeeting, WorkflowError } from "./service.ts"
import { getMeetingWorkItemsOverview } from "./work-items.ts"

/**
 * Input Contribution 탭(kind='input') 및 Meeting Minutes 결과문서(kind='output').
 * - Work Item 문서: workItemId가 있는 것
 * - 그 밖의 문서: workItemId 없이 제목·제출자 이름·이메일과 함께 등록
 * 파일 자체는 meeting_inputs에 저장한다.
 */

export type ContributionKind = "input" | "output"

export type Contribution = {
  id: string
  meetingId: string
  kind: ContributionKind
  workItemId: string | null
  title: string
  submitterName: string
  submitterEmail: string
  decisionNote: string
  inputId: string
  fileName: string
  createdAt: string
  /** 올린 순서대로 붙는 문서 번호(예: "N590"). 시작 번호가 없으면 null */
  number: string | null
  /** 사용자가 직접 지정한 번호면 true (자동 번호는 이 번호를 건너뛴다) */
  manualNumber: boolean
  outputNumberExcluded?: boolean
}

type Row = Record<string, unknown>

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const rowTo = (r: Row): Contribution => ({
  id: String(r.id),
  meetingId: String(r.meeting_id),
  kind: r.kind === "output" ? "output" : "input",
  workItemId: r.work_item_id ? String(r.work_item_id) : null,
  title: String(r.title).replace(/[\u0000-\u001f]+/g, " ").trim(),
  submitterName: String(r.submitter_name),
  submitterEmail: String(r.submitter_email),
  decisionNote: String(r.decision_note ?? ""),
  inputId: String(r.input_id),
  fileName: String(r.original_name ?? ""),
  createdAt: String(r.created_at),
  number: null,
  manualNumber: r.manual_no != null,
})

const startNumber = (raw: string | undefined) => { const m = (raw ?? "").match(/(\d+)/); return m ? Number(m[1]) : null }

/**
 * 결과문서(kind='output') 번호 배정:
 * - 시작 결과문서 번호(outputStartNo)가 있으면, 기고서(kind='input')가 등록된 Work Item들은
 *   결과문서 파일 업로드 전에도 화면(Work Item) 순서대로 번호를 미리 배정받는다.
 * - 해당 Work Item에 결과문서가 업로드되면 미리 배정된 번호를 그대로 사용한다(여러 건이면 연속 배정).
 * - 그 밖의 결과문서는 Work Item 결과문서 번호 뒤에 이어서 번호가 붙는다.
 */
export function computeOutputAllocation(meetingId: string): {
  outputs: Contribution[]
  byWorkItem: Record<string, string[]>
} {
  const meeting = getMeeting(meetingId)
  const start = startNumber(meeting.outputStartNo)
  const locked = meeting.outputNumbersLocked
  const db = getDb()
  const inputWiRows = db
    .prepare("SELECT DISTINCT work_item_id FROM meeting_contributions WHERE meeting_id = ? AND kind = 'input' AND work_item_id IS NOT NULL")
    .all(meetingId) as Row[]
  const inputWiSet = new Set(inputWiRows.map((r) => String(r.work_item_id)))
  const rows = db
    .prepare(
      `SELECT c.*, i.original_name FROM meeting_contributions c JOIN meeting_inputs i ON i.id = c.input_id
       WHERE c.meeting_id = ? AND c.kind = 'output' ORDER BY c.created_at ASC, c.rowid ASC`,
    )
    .all(meetingId) as Row[]
  const items = getMeetingWorkItemsOverview(meetingId).items
  const workItems = items.filter((w) => w.category !== "excluded")
  const excludedItems = new Set(items.filter((w) => w.outputNumberExcluded).map((w) => w.id))
  const isExcluded = (row: Row) => excludedItems.has(String(row.work_item_id))
  const withoutNumber = (row: Row): Contribution => isExcluded(row) ? { ...rowTo(row), outputNumberExcluded: true } : rowTo(row)
  const order = new Map(workItems.map((w, i) => [w.id, i]))
  const byWiRows = new Map<string, Row[]>()
  const otherRows: Row[] = []
  for (const r of rows) {
    const wid = r.work_item_id ? String(r.work_item_id) : null
    if (wid && order.has(wid)) {
      const list = byWiRows.get(wid) ?? []
      list.push(r)
      byWiRows.set(wid, list)
    } else {
      otherRows.push(r)
    }
  }

  const byWorkItem: Record<string, string[]> = {}
  const outputs: Contribution[] = []

  if (locked) {
    const usedNumbers = new Set<number>()
    for (const r of rows) {
      if (r.fixed_no != null && !isExcluded(r)) usedNumbers.add(Number(r.fixed_no))
    }
    let cursor = start ?? 1
    for (const w of workItems) {
      const wiRows = byWiRows.get(w.id) ?? []
      if (w.outputNumberExcluded) {
        outputs.push(...wiRows.map(withoutNumber))
        continue
      }
      const hasInput = inputWiSet.has(w.id)
      if (wiRows.length > 0) {
        const nums: string[] = []
        for (const r of wiRows) {
          const num = r.fixed_no == null ? null : `N${Number(r.fixed_no)}`
          if (num) nums.push(num)
          outputs.push({ ...rowTo(r), number: num })
        }
        if (nums.length > 0) byWorkItem[w.id] = nums
      } else if (hasInput && start !== null) {
        while (usedNumbers.has(cursor)) cursor++
        byWorkItem[w.id] = [`N${cursor}`]
        usedNumbers.add(cursor)
        cursor++
      }
    }
    for (const r of otherRows) {
      outputs.push(isExcluded(r) ? withoutNumber(r) : { ...rowTo(r), number: r.fixed_no == null ? null : `N${Number(r.fixed_no)}` })
    }
    return { outputs, byWorkItem }
  }

  if (start === null) {
    for (const w of workItems) {
      for (const r of byWiRows.get(w.id) ?? []) outputs.push(withoutNumber(r))
    }
    for (const r of otherRows) outputs.push(withoutNumber(r))
    return { outputs, byWorkItem }
  }

  let cursor = start
  for (const w of workItems) {
    const wiRows = byWiRows.get(w.id) ?? []
    if (w.outputNumberExcluded) {
      outputs.push(...wiRows.map(withoutNumber))
      continue
    }
    const hasInput = inputWiSet.has(w.id)
    if (wiRows.length > 0) {
      const nums: string[] = []
      for (const r of wiRows) {
        const num = `N${cursor++}`
        nums.push(num)
        outputs.push({ ...rowTo(r), number: num })
      }
      byWorkItem[w.id] = nums
    } else if (hasInput) {
      byWorkItem[w.id] = [`N${cursor++}`]
    }
  }
  for (const r of otherRows) {
    outputs.push(isExcluded(r) ? withoutNumber(r) : { ...rowTo(r), number: `N${cursor++}` })
  }
  return { outputs, byWorkItem }
}

/**
 * 기고서/결과문서 목록(화면 순서): Work Item 순서(시트 순) → 그 안에서 올린 순서, 그다음 그 밖의 문서(올린 순서).
 * 번호: 고정 전에는 화면 순서대로 시작 번호부터 매기고, 고정 후에는 저장된 번호(늦게 낸 것은 마지막 번호 + 1)를 쓴다.
 * 수동 번호(manual_no)가 있는 기고서는 그 번호를 쓰고, 자동 번호는 수동 번호들을 건너뛴다.
 */
export function listContributions(meetingId: string, kind: ContributionKind = "input"): Contribution[] {
  if (kind === "output") {
    return computeOutputAllocation(meetingId).outputs
  }
  const meeting = getMeeting(meetingId)
  const start = startNumber(meeting.contributionStartNo)
  const locked = meeting.contributionNumbersLocked
  const rows = getDb()
    .prepare(
      `SELECT c.*, i.original_name FROM meeting_contributions c JOIN meeting_inputs i ON i.id = c.input_id
       WHERE c.meeting_id = ? AND c.kind = 'input' ORDER BY c.created_at ASC, c.rowid ASC`,
    )
    .all(meetingId) as Row[]
  const order = new Map(getMeetingWorkItemsOverview(meetingId).items.map((w, i) => [w.id, i]))
  const rank = (r: Row) => (r.work_item_id ? (order.get(String(r.work_item_id)) ?? order.size) : order.size + 1)
  const sorted = rows.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i).map((x) => x.r)
  if (locked) {
    return sorted.map((r) => {
      const n = r.manual_no ?? r.fixed_no
      return { ...rowTo(r), number: n == null ? null : `N${Number(n)}` }
    })
  }
  const manual = new Set(sorted.filter((r) => r.manual_no != null).map((r) => Number(r.manual_no)))
  let next = start
  return sorted.map((r) => {
    if (r.manual_no != null) return { ...rowTo(r), number: `N${Number(r.manual_no)}` }
    if (next === null) return rowTo(r)
    while (manual.has(next)) next++
    return { ...rowTo(r), number: `N${next++}` }
  })
}

/**
 * 기고서 번호 수동 지정(예: 모아서 내기 전에 제출자가 직접 제출해 이미 번호를 받은 경우).
 * value가 비어 있으면 수동 번호를 지우고 자동 번호로 돌아간다.
 */
export function setContributionManualNumber(meetingId: string, id: string, value: unknown): Contribution {
  const meeting = getMeeting(meetingId)
  const r = getDb().prepare("SELECT kind FROM meeting_contributions WHERE id = ? AND meeting_id = ?").get(id, meetingId) as Row | undefined
  if (!r) throw new WorkflowError(404, "기고서를 찾을 수 없습니다")
  if (r.kind !== "input") throw new WorkflowError(400, "기고서(Input Contribution)만 번호를 직접 지정할 수 있습니다")
  const raw = String(value ?? "").trim()
  let n: number | null = null
  if (raw) {
    const m = raw.match(/^N?\s*(\d{1,6})$/i)
    if (!m || Number(m[1]) < 1) throw new WorkflowError(400, "문서 번호는 N593처럼 입력하세요")
    n = Number(m[1])
    const others = listContributions(meetingId, "input").filter((c) => c.id !== id)
    const taken = meeting.contributionNumbersLocked ? others.find((c) => c.number === `N${n}`) : others.find((c) => c.manualNumber && c.number === `N${n}`)
    if (taken) {
      throw new WorkflowError(400, meeting.contributionNumbersLocked
        ? `N${n}은(는) 이미 다른 기고서(${taken.title || taken.fileName})가 쓰고 있습니다. 번호 고정을 풀고 지정하세요.`
        : `N${n}은(는) 이미 다른 기고서(${taken.title || taken.fileName})에 직접 지정한 번호입니다.`)
    }
  }
  getDb().prepare("UPDATE meeting_contributions SET manual_no = ? WHERE id = ? AND meeting_id = ?").run(n, id, meetingId)
  return listContributions(meetingId, "input").find((c) => c.id === id)!
}

/** 번호 고정/해제. 고정하면 지금 화면 순서의 번호를 저장하고, 이후 등록분은 마지막 번호 + 1을 받는다. */
export function setContributionNumbersLocked(meetingId: string, locked: boolean, kind: ContributionKind = "input"): Meeting {
  for (let attempt = 0; attempt < 3; attempt++) {
    const meeting = getMeeting(meetingId)
    const rawStart = kind === "output" ? meeting.outputStartNo : meeting.contributionStartNo
    if (locked && startNumber(rawStart) === null) {
      throw new WorkflowError(400, kind === "output" ? "먼저 시작 결과문서 번호를 입력하세요" : "먼저 시작 기고서 번호를 입력하세요")
    }
    try {
      return transaction(getDb(), () => {
        const db = getDb()
        if (locked) for (const c of listContributions(meetingId, kind)) db.prepare("UPDATE meeting_contributions SET fixed_no = ? WHERE id = ?").run(c.number === null ? null : Number(c.number.slice(1)), c.id)
        else db.prepare("UPDATE meeting_contributions SET fixed_no = NULL WHERE meeting_id = ? AND kind = ?").run(meetingId, kind)
        return updateMeeting(
          meetingId,
          kind === "output" ? { outputNumbersLocked: locked } : { contributionNumbersLocked: locked },
          meeting.version,
        )
      })
    } catch (error) {
      if (!(error instanceof WorkflowError) || error.status !== 409 || attempt === 2) throw error
    }
  }
  throw new WorkflowError(409, "저장하지 못했습니다. 다시 시도하세요.")
}

export function addContribution(
  meetingId: string,
  meta: { workItemId?: unknown; title?: unknown; submitterName?: unknown; submitterEmail?: unknown; kind?: unknown },
  fileName: string,
  bytes: Uint8Array,
): Contribution {
  getMeeting(meetingId)
  const kind: ContributionKind = meta.kind === "output" ? "output" : "input"
  const workItemId = typeof meta.workItemId === "string" && meta.workItemId.trim() ? meta.workItemId.trim() : null
  const title = String(meta.title ?? "").trim().slice(0, 500)
  const submitterName = String(meta.submitterName ?? "").trim().slice(0, 200)
  const submitterEmail = String(meta.submitterEmail ?? "").trim().slice(0, 320)
  let outputNumberExcluded = false
  if (workItemId) {
    const item = getMeetingWorkItemsOverview(meetingId).items.find((i) => i.id === workItemId)
    if (!item) throw new WorkflowError(404, "Work Item을 찾을 수 없습니다")
    outputNumberExcluded = kind === "output" && item.outputNumberExcluded
  } else if (!title) {
    throw new WorkflowError(400, "문서 제목을 입력하세요")
  }
  if (submitterEmail && !EMAIL_RE.test(submitterEmail)) throw new WorkflowError(400, "제출자 이메일 형식을 확인하세요")
  const meeting = getMeeting(meetingId)
  const isLocked = kind === "output" ? meeting.outputNumbersLocked : meeting.contributionNumbersLocked
  const rawStart = kind === "output" ? meeting.outputStartNo : meeting.contributionStartNo
  let reservedOutputNo: number | null = null
  if (kind === "output" && isLocked && workItemId && !outputNumberExcluded) {
    const pre = computeOutputAllocation(meetingId)
    const existingForWi = pre.outputs.filter((c) => c.workItemId === workItemId)
    const reserved = pre.byWorkItem[workItemId]?.[0]
    if (existingForWi.length === 0 && reserved) {
      reservedOutputNo = Number(reserved.slice(1))
    }
  }
  const notePrefix = kind === "output" ? "output-doc" : "contribution"
  const input = addInput(meetingId, fileName, bytes, workItemId ? `${notePrefix}:work-item` : `${notePrefix}:other`, { maxBytes: MAX_CONTRIBUTION_BYTES, allowedExts: kind === "input" ? CONTRIBUTION_EXTS : undefined })
  const id = randomUUID()
  getDb()
    .prepare(
      `INSERT INTO meeting_contributions (id, meeting_id, kind, work_item_id, title, submitter_name, submitter_email, input_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, meetingId, kind, workItemId, title, submitterName, submitterEmail, input.id, new Date().toISOString())
  if (isLocked && !outputNumberExcluded) {
    if (reservedOutputNo !== null) {
      getDb().prepare("UPDATE meeting_contributions SET fixed_no = ? WHERE id = ?").run(reservedOutputNo, id)
    } else if (kind === "output") {
      const alloc = computeOutputAllocation(meetingId)
      const allNums = [
        ...alloc.outputs.map((c) => c.number),
        ...Object.values(alloc.byWorkItem).flat(),
      ]
        .filter((x): x is string => Boolean(x))
        .map((x) => Number(x.slice(1)))
      const maxRow = getDb().prepare("SELECT MAX(fixed_no) AS m FROM meeting_contributions WHERE meeting_id = ? AND kind = 'output'").get(meetingId) as Row
      if (maxRow.m != null) allNums.push(Number(maxRow.m))
      const next = allNums.length ? Math.max(...allNums) + 1 : (startNumber(rawStart) ?? 1)
      getDb().prepare("UPDATE meeting_contributions SET fixed_no = ? WHERE id = ?").run(next, id)
    } else {
      // 고정 후 늦게 올린 기고서: 지금까지 가장 큰 번호(수동 번호 포함) + 1 (지운 번호는 다시 쓰지 않음)
      const max = getDb().prepare("SELECT MAX(COALESCE(manual_no, fixed_no)) AS m FROM meeting_contributions WHERE meeting_id = ? AND kind = ?").get(meetingId, kind) as Row
      const next = max.m == null ? (startNumber(rawStart) ?? 1) : Number(max.m) + 1
      getDb().prepare("UPDATE meeting_contributions SET fixed_no = ? WHERE id = ?").run(next, id)
    }
  }
  return listContributions(meetingId, kind).find((c) => c.id === id)!
}

export function updateContributionNote(meetingId: string, id: string, decisionNote: unknown): Contribution {
  getMeeting(meetingId)
  const r = getDb().prepare("SELECT kind FROM meeting_contributions WHERE id = ? AND meeting_id = ?").get(id, meetingId) as Row | undefined
  if (!r) throw new WorkflowError(404, "기고서를 찾을 수 없습니다")
  const note = String(decisionNote ?? "").trim().slice(0, 4000)
  getDb().prepare("UPDATE meeting_contributions SET decision_note = ? WHERE id = ? AND meeting_id = ?").run(note, id, meetingId)
  const kind: ContributionKind = r.kind === "output" ? "output" : "input"
  return listContributions(meetingId, kind).find((c) => c.id === id)!
}

export function deleteContribution(meetingId: string, id: string) {
  const r = getDb().prepare("SELECT input_id FROM meeting_contributions WHERE id = ? AND meeting_id = ?").get(id, meetingId) as Row | undefined
  if (!r) throw new WorkflowError(404, "기고서를 찾을 수 없습니다")
  // deleteInput이 기고서 기록도 함께 지운다(진행 중 요청이 쓰는 파일이면 거부).
  deleteInput(meetingId, String(r.input_id))
}

/** 전체 다운로드: 배정된 번호를 앞에 붙여 "N590-원래파일명" 으로 모은 ZIP. */
export function contributionsZip(meetingId: string, kind: ContributionKind = "input"): { bytes: Uint8Array; fileName: string } {
  const list = listContributions(meetingId, kind)
  if (!list.length) throw new WorkflowError(404, kind === "output" ? "등록된 결과문서가 없습니다" : "등록된 기고서가 없습니다")
  if (list.some((c) => !c.number && !c.outputNumberExcluded)) throw new WorkflowError(400, kind === "output" ? "먼저 시작 결과문서 번호를 입력하세요" : "먼저 시작 기고서 번호를 입력하세요")
  const zip = new PizZip()
  const sortNumber = (c: Contribution) => c.number ? Number(c.number.slice(1)) : Number.MAX_SAFE_INTEGER
  list.sort((a, b) => sortNumber(a) - sortNumber(b))
  for (const c of list) {
    const r = getDb().prepare("SELECT stored_rel_path FROM meeting_inputs WHERE id = ?").get(c.inputId) as Row
    const prefix = c.number ? `${c.number}-` : ""
    const name = c.fileName.toUpperCase().startsWith(prefix.toUpperCase()) ? c.fileName : `${prefix}${c.fileName}`
    const extension = name.match(/\.[^.]+$/)?.[0] ?? ""
    const base = extension ? name.slice(0, -extension.length) : name
    let entryName = name
    for (let index = 2; zip.file(entryName); index++) entryName = `${base}-${index}${extension}`
    zip.file(entryName, readStored(String(r.stored_rel_path)))
  }
  const bytes = new Uint8Array(zip.generate({ type: "nodebuffer", compression: "DEFLATE" }))
  const label = kind === "output" ? "OutputDocs" : "Contributions"
  const name = getMeeting(meetingId).group.trim().replace(/\s+/g, "") || label
  const numbered = list.filter((c) => c.number)
  const range = numbered.length ? `-${numbered[0].number}-${numbered.at(-1)?.number}` : ""
  return { bytes, fileName: `${name}-${label}${range}.zip` }
}
