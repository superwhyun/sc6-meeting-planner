import { createHash, randomUUID } from "node:crypto"
import { readFileSync, rmSync } from "node:fs"
import path from "node:path"

import { REASONING_EFFORTS, meetingGroupType, type GroupType, type Meeting, type ReasoningEffort } from "../schemas.ts"
import { getDb, transaction } from "../db.ts"
import { docxText } from "../render.ts"
import { WorkflowError, getMeeting } from "../service.ts"
import { displayFileName, readStored, resolveStored, writeNewFile } from "../storage.ts"
import { inspectZipEntries } from "../xlsx.ts"
import { checkInputFile, exchangeRoot, InputFileError, jobDir, listOutputs, outputDir } from "./files.ts"
import { finalizeDocx } from "../filldoc-cli.ts"
import { extractCsvAgendaItems, extractCsvDocLinks, type CsvAgendaEntry, type DocLinkEntry } from "../docx-links.ts"
import { trimXlsx } from "../xlsx-trim.ts"
import { verifiedTemplates } from "../template-registry.ts"
import { HermesHttpError, MIN_JOB_TIMEOUT_SECONDS, type HermesClient, type HermesRun } from "./hermes.ts"
import { stageTemplate } from "../stage-templates.ts"
import { buildHermesChecklistPayload, buildHermesWorkItemsPayload } from "../work-items.ts"
import { clarificationAnswer, clarificationFor } from "./ag-ui.ts"
import { ACCEPT_REMAINING_TBD, AGENT_TASK_LABELS, AGENT_TASKS, FINAL_AGENDA_LIST_LABELS, NON_WG_HIDDEN_TASKS, STAGE_TEMPLATES, buildInput, buildInstructions, checkTaskPrompt, defaultTaskPrompt, readReply, type AgentTask, type FinalMessage, type RunRequest } from "./prompt.ts"

/**
 * 얇은 Hermes 경로의 상태 관리(인프라): 입력 파일, durable job, 산출물, 현재 문서.
 * 문서 내용 판단은 하지 않는다. 앱은 Hermes가 만든 DOCX를 기계적으로만 검사한다(열림/미치환 표식/도구 기록).
 */

type Row = Record<string, unknown>
const now = () => new Date().toISOString()
const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex")

export type JobStatus = "queued" | "running" | "succeeded" | "needs_clarification" | "failed" | "cancelled" | "interrupted" | "unknown_execution"
export const TERMINAL: JobStatus[] = ["succeeded", "needs_clarification", "failed", "cancelled", "interrupted", "unknown_execution"]

// ---------------------------------------------------------------- inputs

export type MeetingInput = { id: string; meetingId: string; originalName: string; ext: string; sha256: string; size: number; note: string; createdAt: string }

const rowToInput = (r: Row): MeetingInput => ({
  id: String(r.id),
  meetingId: String(r.meeting_id),
  originalName: String(r.original_name),
  ext: String(r.ext),
  sha256: String(r.sha256),
  size: Number(r.size),
  note: String(r.note),
  createdAt: String(r.created_at),
})

export function addInput(meetingId: string, originalName: string, bytes: Uint8Array, note = "", opts: { maxBytes?: number; allowedExts?: readonly string[] } = {}): MeetingInput {
  getMeeting(meetingId)
  const name = displayFileName(originalName)
  let ext: string
  try {
    ext = checkInputFile(name, bytes, opts.maxBytes, opts.allowedExts)
  } catch (e) {
    if (e instanceof InputFileError) throw new WorkflowError(400, e.message)
    throw e
  }
  // Google Sheets exports keep ~1000 formatted-but-empty rows per sheet; store only rows with values.
  if (ext === "xlsx") bytes = trimXlsx(bytes).bytes
  const id = randomUUID()
  const rel = writeNewFile(["inputs", meetingId, `${id}.${ext}`], bytes)
  getDb()
    .prepare("INSERT INTO meeting_inputs (id, meeting_id, original_name, ext, stored_rel_path, sha256, size, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, meetingId, name, ext, rel, sha256(bytes), bytes.length, note.slice(0, 300), now())
  return getInput(meetingId, id)
}

export function getInput(meetingId: string, id: string): MeetingInput {
  const r = getDb().prepare("SELECT * FROM meeting_inputs WHERE id = ? AND meeting_id = ?").get(id, meetingId) as Row | undefined
  if (!r) throw new WorkflowError(404, "입력 파일을 찾을 수 없습니다")
  return rowToInput(r)
}

/** 대기 중·실행 중 요청이 쓰는 파일인지(직접 선택 또는 이어서 요청의 이전 산출물). */
function usedByActiveJob(meetingId: string, kind: "input" | "artifact", id: string): boolean {
  const active = getDb().prepare("SELECT input_ids, artifact_ids, parent_job_id FROM agent_jobs WHERE meeting_id = ? AND status IN ('queued', 'running')").all(meetingId) as Row[]
  return active.some((r) => {
    if (kind === "input") return (JSON.parse(String(r.input_ids)) as string[]).includes(id)
    if ((JSON.parse(String(r.artifact_ids ?? "[]")) as string[]).includes(id)) return true
    return !!r.parent_job_id && !!getDb().prepare("SELECT 1 FROM agent_artifacts WHERE id = ? AND job_id = ?").get(id, String(r.parent_job_id))
  })
}

function removeStored(rel: string) {
  try {
    rmSync(resolveStored(rel), { force: true })
  } catch (error) {
    console.error("[v0] 저장 파일 삭제 실패:", error)
  }
}

/** 첨부 파일 삭제. 진행 중인 요청이 쓰는 파일은 지우지 않는다. */
export function deleteInput(meetingId: string, inputId: string) {
  const r = getDb().prepare("SELECT stored_rel_path FROM meeting_inputs WHERE id = ? AND meeting_id = ?").get(inputId, meetingId) as Row | undefined
  if (!r) throw new WorkflowError(404, "입력 파일을 찾을 수 없습니다")
  if (usedByActiveJob(meetingId, "input", inputId)) throw new WorkflowError(409, "진행 중인 요청이 사용하는 파일은 삭제할 수 없습니다")
  getDb().prepare("DELETE FROM meeting_contributions WHERE input_id = ? AND meeting_id = ?").run(inputId, meetingId)
  getDb().prepare("DELETE FROM meeting_inputs WHERE id = ? AND meeting_id = ?").run(inputId, meetingId)
  removeStored(String(r.stored_rel_path))
}

/** 생성 문서 삭제. 진행 중인 요청이 쓰는 문서는 지우지 않는다. */
export function deleteArtifact(meetingId: string, artifactId: string) {
  const r = getDb().prepare("SELECT stored_rel_path FROM agent_artifacts WHERE id = ? AND meeting_id = ?").get(artifactId, meetingId) as Row | undefined
  if (!r) throw new WorkflowError(404, "문서를 찾을 수 없습니다")
  if (usedByActiveJob(meetingId, "artifact", artifactId)) throw new WorkflowError(409, "진행 중인 요청이 사용하는 문서는 삭제할 수 없습니다")
  getDb().prepare("DELETE FROM agent_artifacts WHERE id = ? AND meeting_id = ?").run(artifactId, meetingId)
  removeStored(String(r.stored_rel_path))
}

export function listInputs(meetingId: string): MeetingInput[] {
  return (getDb().prepare("SELECT * FROM meeting_inputs WHERE meeting_id = ? ORDER BY created_at DESC").all(meetingId) as Row[]).map(rowToInput)
}

export function inputFile(meetingId: string, id: string) {
  const r = getDb().prepare("SELECT * FROM meeting_inputs WHERE id = ? AND meeting_id = ?").get(id, meetingId) as Row | undefined
  if (!r) throw new WorkflowError(404, "입력 파일을 찾을 수 없습니다")
  const bytes = readStored(String(r.stored_rel_path))
  if (sha256(bytes) !== r.sha256) throw new WorkflowError(500, "저장된 입력 파일 checksum이 다릅니다")
  return { bytes, name: String(r.original_name) }
}

// ---------------------------------------------------------------- jobs

export type AgentArtifact = { id: string; jobId: string; task: string; fileName: string; sha256: string; size: number; templateId: string | null; checks: { unresolved: string[]; filldocRendered: boolean; readable: boolean }; createdAt: string }

export type AgentJob = {
  id: string
  meetingId: string
  meetingSnapshot: Meeting | null
  task: AgentTask
  taskLabel: string
  instruction: string
  reasoningEffort: ReasoningEffort
  inputIds: string[]
  artifactIds: string[]
  parentJobId: string | null
  status: JobStatus
  requestHash: string
  idempotencyKey: string
  hermesSessionId: string
  hermesRunId: string | null
  hermesBaseUrl: string | null
  attempts: number
  cancelRequested: boolean
  timeoutSeconds: number
  result: (FinalMessage & { toolCalls?: Array<Record<string, unknown>>; hermes?: Record<string, unknown> }) | null
  error: string | null
  unknownReviewedAt: string | null
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
  updatedAt: string
  artifacts: AgentArtifact[]
  events: Array<{ at: string; kind: string; detail: string }>
}

function rowToArtifact(r: Row): AgentArtifact {
  return {
    id: String(r.id),
    jobId: String(r.job_id),
    task: String(r.task),
    fileName: String(r.file_name),
    sha256: String(r.sha256),
    size: Number(r.size),
    templateId: r.template_id ? String(r.template_id) : null,
    checks: JSON.parse(String(r.checks)),
    createdAt: String(r.created_at),
  }
}

function rowToJob(r: Row): AgentJob {
  const db = getDb()
  const id = String(r.id)
  return {
    id,
    meetingId: String(r.meeting_id),
    meetingSnapshot: r.meeting_snapshot ? JSON.parse(String(r.meeting_snapshot)) : null,
    task: r.task as AgentTask,
    taskLabel: AGENT_TASK_LABELS[r.task as AgentTask] ?? String(r.task),
    instruction: String(r.instruction),
    reasoningEffort: (String(r.reasoning_effort ?? "") as ReasoningEffort),
    inputIds: JSON.parse(String(r.input_ids)),
    artifactIds: JSON.parse(String(r.artifact_ids ?? "[]")),
    parentJobId: r.parent_job_id ? String(r.parent_job_id) : null,
    status: r.status as JobStatus,
    requestHash: String(r.request_hash),
    idempotencyKey: String(r.idempotency_key),
    hermesSessionId: String(r.hermes_session_id),
    hermesRunId: r.hermes_run_id ? String(r.hermes_run_id) : null,
    hermesBaseUrl: r.hermes_base_url ? String(r.hermes_base_url) : null,
    attempts: Number(r.attempts),
    cancelRequested: Number(r.cancel_requested) === 1,
    timeoutSeconds: Number(r.timeout_seconds),
    result: r.result ? JSON.parse(String(r.result)) : null,
    error: r.error ? String(r.error) : null,
    unknownReviewedAt: r.unknown_reviewed_at ? String(r.unknown_reviewed_at) : null,
    createdAt: String(r.created_at),
    startedAt: r.started_at ? String(r.started_at) : null,
    finishedAt: r.finished_at ? String(r.finished_at) : null,
    updatedAt: String(r.updated_at),
    artifacts: (db.prepare("SELECT * FROM agent_artifacts WHERE job_id = ? ORDER BY created_at").all(id) as Row[]).map(rowToArtifact),
    events: (db.prepare("SELECT at, kind, detail FROM agent_job_events WHERE job_id = ? ORDER BY at, rowid").all(id) as Row[]).map((e) => ({ at: String(e.at), kind: String(e.kind), detail: String(e.detail) })),
  }
}

export function event(jobId: string, kind: string, detail: string) {
  getDb().prepare("INSERT INTO agent_job_events (id, job_id, at, kind, detail) VALUES (?, ?, ?, ?, ?)").run(randomUUID(), jobId, now(), kind, detail.slice(0, 4000))
}

export function getJob(meetingId: string, jobId: string): AgentJob {
  const r = getDb().prepare("SELECT * FROM agent_jobs WHERE id = ? AND meeting_id = ?").get(jobId, meetingId) as Row | undefined
  if (!r) throw new WorkflowError(404, "작업을 찾을 수 없습니다")
  return rowToJob(r)
}

function getJobById(jobId: string): AgentJob {
  const r = getDb().prepare("SELECT * FROM agent_jobs WHERE id = ?").get(jobId) as Row | undefined
  if (!r) throw new Error("job not found")
  return rowToJob(r)
}

export function listJobs(meetingId: string): AgentJob[] {
  return (getDb().prepare("SELECT * FROM agent_jobs WHERE meeting_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 100").all(meetingId) as Row[]).map(rowToJob)
}

export type CreateJobInput = { task?: unknown; instruction?: unknown; reasoningEffort?: unknown; inputIds?: unknown; parentJobId?: unknown; repeat?: unknown; artifactIds?: unknown; resume?: unknown }

/** Resolutions의 입력 문서: WG는 Recommendations, AG·AHG는 Meeting Minutes(최신 것). */
export function resolutionsSource(meetingId: string, groupType: GroupType): { label: string; artifact: AgentArtifact | null } {
  const srcTask = groupType === "WG" ? "draft_recommendations" : "meeting_minutes"
  const r = getDb().prepare("SELECT * FROM agent_artifacts WHERE meeting_id = ? AND task = ? ORDER BY created_at DESC LIMIT 1").get(meetingId, srcTask) as Row | undefined
  return { label: groupType === "WG" ? "Recommendations" : "Meeting Minutes", artifact: r ? rowToArtifact(r) : null }
}

/**
 * 작업 등록. 같은 요청(회의·작업·지시·입력 checksum·부모)이 진행 중이면 그 작업을 돌려준다(중복 실행 방지).
 * unknown_execution(실행 여부 불명) 상태의 같은 요청은 사용자가 확인하기 전에는 새로 실행하지 않는다.
 */
export function createJob(meetingId: string, body: CreateJobInput, opts: { timeoutSeconds?: number } = {}): { job: AgentJob; deduplicated: boolean } {
  const meeting = getMeeting(meetingId)
  if (typeof body.task !== "string" || !(AGENT_TASKS as readonly string[]).includes(body.task)) throw new WorkflowError(400, "작업 종류를 선택하세요")
  const task = body.task as AgentTask
  const resuming = body.resume !== undefined
  const parent = body.parentJobId ? getJob(meetingId, String(body.parentJobId)) : null
  if (parent && parent.task !== task) throw new WorkflowError(400, "같은 단계의 작업에만 이어서 요청할 수 있습니다")
  if (parent && !TERMINAL.includes(parent.status)) throw new WorkflowError(409, "이전 작업이 아직 끝나지 않았습니다")
  const instruction = resuming
    ? parent && clarificationAnswer(parent, body.resume)
    : typeof body.instruction === "string" ? body.instruction.trim() : defaultTaskPrompt(task, meetingGroupType(meeting))
  if (instruction === null) throw new WorkflowError(400, "Hermes 추가 질문에 답변을 입력하세요")
  const problem = checkTaskPrompt(instruction)
  if (problem) throw new WorkflowError(400, problem)
  const db = getDb()
  const previousAnswer = () => {
    if (!resuming || !parent) return null
    const children = db.prepare("SELECT * FROM agent_jobs WHERE meeting_id = ? AND parent_job_id = ? ORDER BY created_at DESC, rowid DESC").all(meetingId, parent.id) as Row[]
    const matching = children.find((child) => child.instruction === instruction)
    if (matching) return { job: rowToJob(matching), deduplicated: true }
    if (children.length) throw new WorkflowError(409, "이 질문에는 이미 답변이 제출되었습니다")
    return null
  }
  const previous = previousAnswer()
  if (previous) return previous
  const rawEffort = resuming && parent ? parent.reasoningEffort : body.reasoningEffort == null ? meeting.reasoningEffort : String(body.reasoningEffort).trim().toLowerCase()
  if (!(REASONING_EFFORTS as readonly string[]).includes(rawEffort)) throw new WorkflowError(400, "유효하지 않은 reasoning 옵션입니다")
  const reasoningEffort = rawEffort as ReasoningEffort
  if (meetingGroupType(meeting) !== "WG" && NON_WG_HIDDEN_TASKS.includes(task)) throw new WorkflowError(400, `${meetingGroupType(meeting)}에는 ${AGENT_TASK_LABELS[task]} 단계가 없습니다`)
  const template = stageTemplate(task, meetingGroupType(meeting))
  if (!template.ok) throw new WorkflowError(409, template.problem ?? "사용할 수 없는 템플릿입니다")
  const inputIds = resuming && parent ? parent.inputIds : Array.isArray(body.inputIds) ? body.inputIds.map(String) : []
  if (inputIds.length > 20) throw new WorkflowError(400, "입력 파일은 20개까지 선택할 수 있습니다")
  const inputs = [...new Set(inputIds)].map((id) => getInput(meetingId, id))
  if (task === "final_agenda" && meetingGroupType(meeting) === "WG") {
    // Final Agenda: [0] = WG 문서 목록 CSV, [1] = SC 문서 목록 CSV (순서 고정, 둘 다 필수)
    if (inputs.length !== 2) throw new WorkflowError(400, "Final Agenda는 WG 문서 목록 CSV와 SC 문서 목록 CSV를 모두 올려야 합니다")
    if (inputs.some((i) => i.ext !== "csv")) throw new WorkflowError(400, "Final Agenda 문서 목록은 CSV 파일만 사용할 수 있습니다")
  }
  let artifactIds = resuming && parent ? parent.artifactIds : Array.isArray(body.artifactIds) ? [...new Set(body.artifactIds.map(String))] : []
  if (task === "draft_resolutions" && !resuming) {
    // Resolutions 입력 자동 첨부: WG는 최신 Recommendations, AG·AHG는 최신 Meeting Minutes
    const src = resolutionsSource(meetingId, meetingGroupType(meeting))
    if (!src.artifact) throw new WorkflowError(400, `먼저 ${src.label} 문서를 만드세요. Resolutions는 ${src.label} 문서를 바탕으로 작성합니다.`)
    artifactIds = [src.artifact.id]
  }
  if (artifactIds.length + inputs.length > 20) throw new WorkflowError(400, "첨부 파일은 20개까지 선택할 수 있습니다")
  const artifacts = artifactIds.map((id) => {
    const r = getDb().prepare("SELECT * FROM agent_artifacts WHERE id = ? AND meeting_id = ?").get(id, meetingId) as Row | undefined
    if (!r) throw new WorkflowError(404, "첨부할 문서를 찾을 수 없습니다")
    return r
  })
  const CHECKLIST_TASKS: readonly AgentTask[] = ["meeting_minutes", "draft_recommendations", "draft_resolutions"]
  const workItemsPayload = buildHermesWorkItemsPayload(meetingId)
  const checklistPayload = !workItemsPayload && CHECKLIST_TASKS.includes(task) ? buildHermesChecklistPayload(meetingId) : null
  const requestHash = sha256(JSON.stringify({ meetingId, meetingVersion: meeting.version, task, instruction, reasoningEffort, inputs: task === "final_agenda" ? inputs.map((i) => i.sha256) : inputs.map((i) => i.sha256).sort(), artifacts: artifacts.map((a) => a.sha256).sort(), parent: parent?.id ?? null, workItems: workItemsPayload, resolutionChecklist: checklistPayload }))
  return transaction(db, () => {
    const replay = previousAnswer()
    if (replay) return replay
    const same = db.prepare("SELECT * FROM agent_jobs WHERE meeting_id = ? AND request_hash = ? ORDER BY created_at DESC").all(meetingId, requestHash) as Row[]
    const unknown = same.find((r) => r.status === "unknown_execution" && !r.unknown_reviewed_at)
    if (unknown) throw new WorkflowError(409, "같은 요청의 이전 실행 결과를 알 수 없습니다(unknown_execution). 먼저 그 작업을 확인 처리하세요.")
    const reusable = same.find((r) => ["queued", "running"].includes(String(r.status)))
    if (reusable && body.repeat !== true) return { job: rowToJob(reusable), deduplicated: true }
    const id = randomUUID()
    const ts = now()
    const sameModel = parent && (parent.meetingSnapshot?.model ?? "") === meeting.model && (parent.meetingSnapshot?.modelProvider ?? "") === meeting.modelProvider
    const session = sameModel && parent ? parent.hermesSessionId : `mw-${meetingId.slice(0, 8)}-${task}-${id.slice(0, 8)}`
    const timeout = Math.max(opts.timeoutSeconds ?? MIN_JOB_TIMEOUT_SECONDS, 1)
    db.prepare(
      `INSERT INTO agent_jobs (id, meeting_id, meeting_snapshot, task, instruction, reasoning_effort, input_ids, artifact_ids, parent_job_id, status, request_hash, idempotency_key, hermes_session_id, timeout_seconds, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?)`,
    ).run(id, meetingId, JSON.stringify(meeting), task, instruction, reasoningEffort, JSON.stringify(inputs.map((i) => i.id)), JSON.stringify(artifactIds), parent?.id ?? null, requestHash, `mw-job-${id}`, session, timeout, ts, ts)
    event(id, "queued", `작업 등록 (${AGENT_TASK_LABELS[task]}, 입력 ${inputs.length}개${reasoningEffort ? `, reasoning: ${reasoningEffort}` : ""})`)
    return { job: getJob(meetingId, id), deduplicated: false }
  })
}

export function requestCancel(meetingId: string, jobId: string): AgentJob {
  const job = getJob(meetingId, jobId)
  const db = getDb()
  if (job.status === "queued") {
    const res = db.prepare("UPDATE agent_jobs SET status = 'cancelled', cancel_requested = 1, finished_at = ?, updated_at = ? WHERE id = ? AND status = 'queued'").run(now(), now(), jobId)
    if (Number(res.changes) === 1) {
      event(jobId, "cancelled", "실행 전에 취소됨")
    }
  } else if (job.status === "running") {
    db.prepare("UPDATE agent_jobs SET cancel_requested = 1, updated_at = ? WHERE id = ?").run(now(), jobId)
    event(jobId, "cancel_requested", "취소 요청 — worker가 Hermes run stop을 보냅니다")
  } else {
    throw new WorkflowError(409, "이미 끝난 작업은 취소할 수 없습니다")
  }
  return getJob(meetingId, jobId)
}

export function acknowledgeUnknown(meetingId: string, jobId: string): AgentJob {
  const job = getJob(meetingId, jobId)
  if (job.status !== "unknown_execution") throw new WorkflowError(409, "실행 여부 불명 상태의 작업이 아닙니다")
  getDb().prepare("UPDATE agent_jobs SET unknown_reviewed_at = ?, updated_at = ? WHERE id = ?").run(now(), now(), jobId)
  event(jobId, "unknown_reviewed", "사용자가 실행 여부 불명 상태를 확인함 (재실행은 새 요청으로)")
  return getJob(meetingId, jobId)
}

/** 종료된 요청 이력과 해당 요청의 이벤트·생성 문서·임시 작업 폴더를 삭제한다. */
export function deleteJob(meetingId: string, jobId: string) {
  const job = getJob(meetingId, jobId)
  if (job.status === "queued" || job.status === "running") {
    throw new WorkflowError(409, "진행 중인 요청은 삭제할 수 없습니다. 먼저 취소하세요.")
  }
  if (job.artifacts.some((a) => usedByActiveJob(meetingId, "artifact", a.id))) {
    throw new WorkflowError(409, "진행 중인 요청이 사용하는 생성 문서가 포함되어 삭제할 수 없습니다")
  }
  const db = getDb()
  const storedPaths = transaction(db, () => {
    const rows = db.prepare("SELECT stored_rel_path FROM agent_artifacts WHERE job_id = ? AND meeting_id = ?").all(jobId, meetingId) as Row[]
    db.prepare("UPDATE agent_jobs SET parent_job_id = ? WHERE parent_job_id = ?").run(job.parentJobId, jobId)
    db.prepare("DELETE FROM agent_artifacts WHERE job_id = ? AND meeting_id = ?").run(jobId, meetingId)
    db.prepare("DELETE FROM agent_job_events WHERE job_id = ?").run(jobId)
    db.prepare("DELETE FROM agent_jobs WHERE id = ? AND meeting_id = ?").run(jobId, meetingId)
    return rows.map((r) => String(r.stored_rel_path))
  })
  for (const rel of storedPaths) removeStored(rel)
  try {
    rmSync(jobDir(exchangeRoot(), jobId), { recursive: true, force: true })
  } catch (error) {
    console.error("[v0] 작업 exchange 디렉토리 삭제 실패:", error)
  }
}

/** 회의 삭제: 회의와 그 첨부 파일·요청 이력·생성 문서·작업 폴더·회의별 Work Items 기록을 모두 지운다. 진행 중인 요청이 있으면 거부. */
export function deleteMeeting(meetingId: string) {
  getMeeting(meetingId)
  const db = getDb()
  const active = db.prepare("SELECT COUNT(*) AS c FROM agent_jobs WHERE meeting_id = ? AND status IN ('queued', 'running')").get(meetingId) as Row
  if (Number(active.c) > 0) throw new WorkflowError(409, "진행 중인 요청이 있어 회의를 삭제할 수 없습니다. 먼저 요청을 취소하세요.")
  const { storedPaths, jobIds } = transaction(db, () => {
    const files = [
      ...(db.prepare("SELECT stored_rel_path FROM meeting_inputs WHERE meeting_id = ?").all(meetingId) as Row[]),
      ...(db.prepare("SELECT stored_rel_path FROM agent_artifacts WHERE meeting_id = ?").all(meetingId) as Row[]),
    ].map((r) => String(r.stored_rel_path))
    const jobs = (db.prepare("SELECT id FROM agent_jobs WHERE meeting_id = ?").all(meetingId) as Row[]).map((r) => String(r.id))
    db.prepare("DELETE FROM agent_job_events WHERE job_id IN (SELECT id FROM agent_jobs WHERE meeting_id = ?)").run(meetingId)
    db.prepare("DELETE FROM agent_artifacts WHERE meeting_id = ?").run(meetingId)
    db.prepare("DELETE FROM agent_jobs WHERE meeting_id = ?").run(meetingId)
    db.prepare("DELETE FROM meeting_contributions WHERE meeting_id = ?").run(meetingId)
    db.prepare("DELETE FROM meeting_inputs WHERE meeting_id = ?").run(meetingId)
    db.prepare("DELETE FROM meeting_work_items WHERE meeting_id = ?").run(meetingId)
    db.prepare("DELETE FROM meetings WHERE id = ?").run(meetingId)
    return { storedPaths: files, jobIds: jobs }
  })
  for (const rel of storedPaths) removeStored(rel)
  for (const jobId of jobIds) {
    try {
      rmSync(jobDir(exchangeRoot(), jobId), { recursive: true, force: true })
    } catch (error) {
      console.error("[v0] 작업 exchange 디렉토리 삭제 실패:", error)
    }
  }
}

// ---------------------------------------------------------------- artifacts / current documents

export function artifactFile(meetingId: string, artifactId: string) {
  const r = getDb().prepare("SELECT * FROM agent_artifacts WHERE id = ? AND meeting_id = ?").get(artifactId, meetingId) as Row | undefined
  if (!r) throw new WorkflowError(404, "산출물을 찾을 수 없습니다")
  const bytes = readStored(String(r.stored_rel_path))
  if (sha256(bytes) !== r.sha256) throw new WorkflowError(500, "저장된 산출물 checksum이 다릅니다")
  return { bytes, fileName: String(r.file_name) }
}

export function listDocuments(meetingId: string): AgentArtifact[] {
  getMeeting(meetingId)
  return (getDb().prepare("SELECT * FROM agent_artifacts WHERE meeting_id = ? ORDER BY created_at DESC").all(meetingId) as Row[]).map(rowToArtifact)
}

// ---------------------------------------------------------------- worker

export type WorkerDeps = { client: HermesClient | null; clientProblem?: string | null; workerId: string; pollMs?: number; leaseMs?: number; sleep?: (ms: number) => Promise<void> }

const defaultSleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function heartbeat(workerId: string, startedAt: string) {
  getDb()
    .prepare("INSERT INTO worker_heartbeats (worker_id, pid, started_at, heartbeat_at) VALUES (?, ?, ?, ?) ON CONFLICT(worker_id) DO UPDATE SET heartbeat_at = excluded.heartbeat_at, pid = excluded.pid")
    .run(workerId, process.pid, startedAt, now())
}

function claimNext(workerId: string, leaseMs: number): AgentJob | null {
  const db = getDb()
  return transaction(db, () => {
    const r = db.prepare("SELECT id FROM agent_jobs WHERE status = 'queued' ORDER BY created_at LIMIT 1").get() as Row | undefined
    if (!r) return null
    const res = db
      .prepare("UPDATE agent_jobs SET status = 'running', lease_owner = ?, lease_expires_at = ?, started_at = COALESCE(started_at, ?), attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'queued'")
      .run(workerId, new Date(Date.now() + leaseMs).toISOString(), now(), now(), String(r.id))
    if (Number(res.changes) !== 1) return null
    return getJobById(String(r.id))
  })
}

function renewLease(jobId: string, workerId: string, leaseMs: number) {
  getDb().prepare("UPDATE agent_jobs SET lease_expires_at = ?, updated_at = ? WHERE id = ? AND lease_owner = ?").run(new Date(Date.now() + leaseMs).toISOString(), now(), jobId, workerId)
}

function finish(jobId: string, status: JobStatus, fields: { error?: string | null; result?: unknown; resultRaw?: string | null }) {
  getDb()
    .prepare("UPDATE agent_jobs SET status = ?, error = ?, result = COALESCE(?, result), result_raw = COALESCE(?, result_raw), finished_at = ?, lease_owner = NULL, lease_expires_at = NULL, updated_at = ? WHERE id = ? AND status = 'running'")
    .run(status, fields.error ?? null, fields.result === undefined ? null : JSON.stringify(fields.result), fields.resultRaw ?? null, now(), now(), jobId)
  event(jobId, status, fields.error ?? "완료")
}

/** Hermes에 보낼 요청: 파일·템플릿·결과 폴더의 위치와 회의 정보만 전달한다. */
function runRequest(job: AgentJob): RunRequest {
  const latestMeeting = getMeeting(job.meetingId)
  const meeting = job.meetingSnapshot
    ? { ...latestMeeting, model: job.meetingSnapshot.model, modelProvider: job.meetingSnapshot.modelProvider }
    : latestMeeting
  const { id: _id, version: _v, createdAt: _c, updatedAt: _u, ...meetingFields } = meeting
  const noAttach = job.task === "draft_agenda"
  const inputs = noAttach ? [] : job.inputIds.map((iid) => {
    const r = getDb().prepare("SELECT original_name, stored_rel_path FROM meeting_inputs WHERE id = ? AND meeting_id = ?").get(iid, job.meetingId) as Row
    return { name: String(r.original_name), path: resolveStored(String(r.stored_rel_path)) }
  }).map((f, idx) => job.task === "final_agenda" && meetingGroupType(meeting) === "WG" ? { ...f, name: `${FINAL_AGENDA_LIST_LABELS[idx] ?? "attachment"} — ${f.name}` } : f)
  const previous: Array<{ name: string; path: string }> = []
  const artifactIds = noAttach ? [] : [...job.artifactIds, ...(job.parentJobId ? getJobById(job.parentJobId).artifacts.map((a) => a.id) : [])]
  for (const id of [...new Set(artifactIds)]) {
    const r = getDb().prepare("SELECT file_name, stored_rel_path FROM agent_artifacts WHERE id = ? AND meeting_id = ?").get(id, job.meetingId) as Row | undefined
    if (!r) throw new WorkflowError(404, "첨부 문서를 찾을 수 없습니다")
    previous.push({ name: String(r.file_name), path: resolveStored(String(r.stored_rel_path)) })
  }
  const template = stageTemplate(job.task, meetingGroupType(meeting))
  if (!template.ok) throw new WorkflowError(409, `${template.fileName}: ${template.problem ?? "사용할 수 없는 템플릿"}`)
  const previousRequests: NonNullable<RunRequest["previousRequests"]> = []
  let parentId = job.parentJobId
  while (parentId) {
    const parent = getJob(job.meetingId, parentId)
    previousRequests.push({ instruction: parent.instruction, reply: clarificationFor(parent)?.message ?? parent.result?.summary_ko ?? "" })
    parentId = parent.parentJobId
  }
  previousRequests.reverse()
  const workItems = buildHermesWorkItemsPayload(job.meetingId)
  const checklistTasks: readonly AgentTask[] = ["meeting_minutes", "draft_recommendations", "draft_resolutions"]
  const resolutionChecklist = !workItems && checklistTasks.includes(job.task) ? buildHermesChecklistPayload(job.meetingId) : null
  return {
    jobId: job.id,
    task: job.task,
    instruction: job.instruction,
    meeting: meetingFields,
    ...(workItems ? { workItems } : {}),
    ...(resolutionChecklist ? { resolutionChecklist } : {}),
    inputs,
    previous,
    ...(job.task === "draft_recommendations" || job.task === "draft_resolutions" ? { references: [{ name: "SC 6 resolution patterns", path: path.join(process.cwd(), "template", "meeting-workflow", "reference", "sc6-resolution-patterns.md") }] } : {}),
    template: { name: template.fileName, path: template.absPath },
    outputDir: outputDir(job.id),
    previousRequests,
  }
}

/** 결과 폴더의 DOCX를 앱 저장소에 등록(후처리 + 기계적 검사). */
function readCsvInputRows(rows: Row[]): string[] {
  const texts: string[] = []
  for (const r of rows) {
    const ext = String(r.ext ?? "").toLowerCase()
    const name = String(r.original_name ?? "").toLowerCase()
    if (ext !== "csv" && !name.endsWith(".csv")) continue
    try {
      texts.push(new TextDecoder("utf-8", { fatal: false }).decode(readStored(String(r.stored_rel_path))))
    } catch {
      // 손상되었거나 읽을 수 없는 CSV는 건너뛴다.
    }
  }
  return texts
}

function collectJobDocLinks(job: AgentJob): DocLinkEntry[] {
  const db = getDb()
  const rows: Row[] = []
  for (const iid of job.inputIds) {
    const r = db.prepare("SELECT original_name, ext, stored_rel_path FROM meeting_inputs WHERE id = ? AND meeting_id = ?").get(iid, job.meetingId) as Row | undefined
    if (r) rows.push(r)
  }
  return readCsvInputRows(rows).flatMap((text) => extractCsvDocLinks(text))
}

/** 회의에 업로드된 모든 CSV 입력에서 기고서 안건 목록을 추출한다. */
export function collectMeetingCsvAgendaItems(meetingId: string): CsvAgendaEntry[] {
  const meeting = getMeeting(meetingId)
  const rows = getDb().prepare("SELECT original_name, ext, stored_rel_path FROM meeting_inputs WHERE meeting_id = ? ORDER BY created_at").all(meetingId) as Row[]
  const byNum = new Map<string, CsvAgendaEntry>()
  for (const item of readCsvInputRows(rows).flatMap((text) => extractCsvAgendaItems(text, { group: meeting.group }))) {
    byNum.set(item.number.toLowerCase(), item)
  }
  return [...byNum.values()]
}

function registerArtifacts(job: AgentJob, reviewTbd = false): { artifacts: AgentArtifact[]; remainingTbd: Set<string> } {
  const root = exchangeRoot()
  const dir = jobDir(root, job.id)
  const db = getDb()
  const existing = new Set(job.artifacts.map((a) => a.fileName))
  const templateId = STAGE_TEMPLATES[job.task]?.id ?? null
  const entry = verifiedTemplates(process.cwd()).find((t) => t.id === templateId)
  const docLinks = collectJobDocLinks(job)
  const remainingTbd = new Set<string>()
  for (const name of listOutputs(root, job.id)) {
    if (existing.has(name)) continue
    let bytes: Uint8Array = new Uint8Array(readFileSync(path.join(dir, "outputs", name)))
    let readable = true
    let unresolved: string[] = []
    try {
      inspectZipEntries(bytes)
      bytes = finalizeDocx(bytes, { linkifyStyle: entry?.linkifyStyle, mergeColumnHeader: entry?.mergeColumnHeader, docLinks })
      const paragraphs = docxText(bytes)
      unresolved = [...new Set(paragraphs.join("\n").match(/\{\{[^}]*\}\}|\{\{|\}\}/g) ?? [])]
      if (reviewTbd && !unresolved.length) {
        const pending = paragraphs.filter((paragraph) => /\bTBD\b/i.test(paragraph))
        if (pending.length) {
          for (const paragraph of pending) {
            const index = paragraph.search(/\bTBD\b/i)
            remainingTbd.add(paragraph.slice(Math.max(0, index - 100), index + 103).trim())
          }
          continue
        }
      }
    } catch {
      readable = false
    }
    const id = randomUUID()
    const rel = writeNewFile(["artifacts", job.meetingId, `${id}.docx`], bytes)
    db.prepare("INSERT INTO agent_artifacts (id, job_id, meeting_id, task, file_name, stored_rel_path, sha256, size, template_id, checks, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      id, job.id, job.meetingId, job.task, name, rel, sha256(bytes), bytes.length, templateId, JSON.stringify({ unresolved, readable }), now(),
    )
    event(job.id, "artifact", `${name} 등록 (미치환 ${unresolved.length})`)
  }
  return { artifacts: getJobById(job.id).artifacts, remainingTbd }
}

function settleFromRun(job: AgentJob, run: HermesRun) {
  const hermesInfo = { run_id: run.run_id, status: run.status, usage: run.usage, runtime: run.runtime, session_id: run.session_id }
  if (run.status === "completed") {
    const output = typeof run.output === "string" ? run.output : ""
    const msg = readReply(output)
    const acceptsTbd = job.instruction.split("\n").some((line) => line.trim() === ACCEPT_REMAINING_TBD)
    const { artifacts, remainingTbd } = registerArtifacts(job, msg.status !== "failed" && !acceptsTbd)
    const result = { ...msg, hermes: hermesInfo }
    const bad = artifacts.filter((a) => !a.checks.readable || a.checks.unresolved.length > 0)
    if (bad.length) return finish(job.id, "failed", { error: `문서 파일 검사 실패(손상 또는 미치환 표시): ${bad.map((a) => a.fileName).join(", ")}`, result, resultRaw: output })
    if (msg.status === "failed") return finish(job.id, "failed", { error: msg.summary_ko, result, resultRaw: output })
    if (remainingTbd.size > 0) {
      const locations = [...remainingTbd].map((paragraph) => `• ${paragraph}`).join("\n")
      const question = `초안에 아래 TBD가 남았습니다. 해당 항목의 값을 알려주세요. 모두 미정으로 둘 경우 답변에 “${ACCEPT_REMAINING_TBD}”를 한 줄로 입력해 주세요.\n\n${locations}`
      return finish(job.id, "needs_clarification", {
        result: { ...result, status: "needs_clarification", summary_ko: "초안에 추가 확인이 필요한 TBD가 남았습니다.", clarifications: [...msg.clarifications, { question }] },
        resultRaw: output,
      })
    }
    // Files determine whether a document was produced. A plain-text question remains visible and can be answered.
    if (msg.status === "needs_clarification" || artifacts.length === 0) {
      return finish(job.id, "needs_clarification", { result, resultRaw: output })
    }
    return finish(job.id, "succeeded", { result, resultRaw: output })
  }

  registerArtifacts(job)
  const err = typeof run.error === "string" ? run.error : run.error ? JSON.stringify(run.error).slice(0, 500) : ""
  if (run.status === "cancelled") return finish(job.id, "cancelled", { error: `Hermes run 취소됨 ${err}`.trim(), result: { status: "failed", summary_ko: "", clarifications: [], hermes: hermesInfo } })
  if (run.status === "interrupted") return finish(job.id, "interrupted", { error: `Hermes run 중단됨(gateway 종료 등) ${err}`.trim() })
  if (run.status === "unknown") return finish(job.id, "unknown_execution", { error: "Hermes가 실행 결과를 알 수 없다고 보고(unknown) — 사용자 확인 필요" })
  return finish(job.id, "failed", { error: `Hermes run 실패: ${err || run.status}`, resultRaw: typeof run.output === "string" ? run.output : null })
}

const ACTIVE_RUN = new Set(["queued", "running", "started", "stopping", "waiting_for_approval", "pending"])

/** 실행 중 job을 Hermes run 상태와 맞춘다. 끝날 때까지 폴링(취소/시간초과 처리 포함). */
async function driveRun(job: AgentJob, deps: WorkerDeps) {
  const client = deps.client!
  const sleep = deps.sleep ?? defaultSleep
  const pollMs = deps.pollMs ?? 3000
  const leaseMs = deps.leaseMs ?? 120_000
  const started = Date.parse(job.startedAt ?? job.createdAt)
  let stopSent = false
  for (;;) {
    const fresh = getJobById(job.id)
    if (fresh.status !== "running") return
    renewLease(job.id, deps.workerId, leaseMs)
    if (!stopSent && (fresh.cancelRequested || Date.now() - started > fresh.timeoutSeconds * 1000)) {
      const why = fresh.cancelRequested ? "사용자 취소" : `시간 초과(${fresh.timeoutSeconds}s)`
      try {
        await client.stopRun(job.hermesRunId!)
        event(job.id, "stop_sent", `${why} → Hermes stop 요청`)
      } catch (e) {
        event(job.id, "stop_failed", `${why} → stop 실패: ${(e as Error).message}`)
      }
      stopSent = true
      if (!fresh.cancelRequested) {
        registerArtifacts(fresh)
        return finish(job.id, "failed", { error: `시간 초과(${fresh.timeoutSeconds}s) — Hermes run 중단 요청함` })
      }
    }
    let run: HermesRun
    try {
      run = await client.getRun(job.hermesRunId!)
    } catch (e) {
      if (e instanceof HermesHttpError && e.status === 404) {
        return finish(job.id, "unknown_execution", { error: "Hermes가 run을 찾지 못함(404) — 실행 여부 불명, 사용자 확인 필요" })
      }
      event(job.id, "poll_error", (e as Error).message)
      await sleep(pollMs)
      continue
    }
    if (!ACTIVE_RUN.has(run.status)) {
      if (stopSent && fresh.cancelRequested && run.status !== "completed") return settleFromRun(fresh, { ...run, status: run.status === "failed" ? "cancelled" : run.status })
      return settleFromRun(fresh, run)
    }
    await sleep(pollMs)
  }
}

async function submit(job: AgentJob, deps: WorkerDeps): Promise<boolean> {
  const client = deps.client!
  try {
    const { runId, replayed } = await client.createRun({
      input: buildInput(runRequest(job)),
      instructions: buildInstructions(job.task),
      sessionId: job.hermesSessionId,
      idempotencyKey: job.idempotencyKey,
      model: job.meetingSnapshot?.model || undefined,
      provider: job.meetingSnapshot?.modelProvider || undefined,
      reasoningEffort: job.reasoningEffort || undefined,
    })
    getDb().prepare("UPDATE agent_jobs SET hermes_run_id = ?, hermes_base_url = ?, updated_at = ? WHERE id = ?").run(runId, client.baseUrl, now(), job.id)
    event(job.id, "submitted", `Hermes POST /v1/runs → ${runId}${replayed ? " (Idempotency-Key replay: 기존 run)" : ""}`)
    return true
  } catch (e) {
    const err = e as HermesHttpError
    if (err instanceof HermesHttpError && err.status === 409) {
      finish(job.id, "unknown_execution", { error: `Hermes가 같은 Idempotency-Key 요청을 거부(${err.code}) — 실행 여부 확인 필요` })
    } else {
      finish(job.id, "failed", { error: `Hermes에 제출하지 못했습니다: ${(e as Error).message}` })
    }
    return false
  }
}

/** queued job 하나를 처리. 처리한 job id 또는 null. */
export async function processNextJob(deps: WorkerDeps): Promise<string | null> {
  const job = claimNext(deps.workerId, deps.leaseMs ?? 120_000)
  if (!job) return null
  event(job.id, "claimed", `worker ${deps.workerId}`)
  if (!deps.client) {
    finish(job.id, "failed", { error: `Hermes 미설정: ${deps.clientProblem ?? "설정 없음"}` })
    return job.id
  }
  try {
    if (await submit(job, deps)) await driveRun(getJobById(job.id), deps)
  } catch (error) {
    console.error("[v0] Hermes 작업 처리 실패:", error)
    finish(job.id, "failed", { error: "실행 결과를 처리하지 못했습니다" })
  }
  return job.id
}

/**
 * worker 재시작 시 reconciliation: 이전 worker가 잡고 있던 running job을 맹목적으로 재실행하지 않는다.
 *  - run id 있음 → Hermes 상태 조회 후 종료 처리 또는 이어서 폴링, 404면 unknown_execution
 *  - run id 없음(제출 응답 전 중단) → 같은 Idempotency-Key로 재제출(Hermes durable ledger가 기존 run을 돌려주거나 새로 시작)
 */
export async function reconcileRunning(deps: WorkerDeps): Promise<string[]> {
  const rows = getDb().prepare("SELECT * FROM agent_jobs WHERE status = 'running' AND (lease_owner IS NULL OR lease_owner != ? OR lease_expires_at < ?)").all(deps.workerId, now()) as Row[]
  const done: string[] = []
  for (const r of rows) {
    const job = rowToJob(r)
    getDb().prepare("UPDATE agent_jobs SET lease_owner = ?, lease_expires_at = ?, updated_at = ? WHERE id = ?").run(deps.workerId, new Date(Date.now() + (deps.leaseMs ?? 120_000)).toISOString(), now(), job.id)
    if (!deps.client) {
      event(job.id, "reconcile_skipped", "Hermes 미설정 — 상태 확인 불가, running 유지")
      continue
    }
    if (job.hermesRunId) {
      event(job.id, "reconcile", `재시작 후 Hermes run ${job.hermesRunId} 상태 확인 (재실행 안 함)`)
      await driveRun(getJobById(job.id), deps)
    } else {
      event(job.id, "reconcile", "run id 기록 전 중단됨 → 같은 Idempotency-Key로 재제출(중복 실행 방지)")
      if (await submit(getJobById(job.id), deps)) await driveRun(getJobById(job.id), deps)
    }
    done.push(job.id)
  }
  return done
}

export function workerStatus() {
  const r = getDb().prepare("SELECT * FROM worker_heartbeats ORDER BY heartbeat_at DESC LIMIT 1").get() as Row | undefined
  if (!r) return { running: false, lastHeartbeat: null as string | null }
  const age = Date.now() - Date.parse(String(r.heartbeat_at))
  return { running: age < 30_000, lastHeartbeat: String(r.heartbeat_at), pid: Number(r.pid) }
}

