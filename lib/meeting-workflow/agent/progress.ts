import { existsSync, readdirSync, statSync } from "node:fs"
import path from "node:path"

import { exchangeRoot, jobDir } from "./files.ts"

/**
 * 요청 진행 상황(화면 표시용): 작업 이벤트와 작업 폴더에 생기는 파일(데이터 JSON, DOCX)로 단계를 정한다.
 * Hermes 내부 진행은 알 수 없으므로 마지막 파일 변경 시각을 함께 보여 준다.
 */

export const PROGRESS_STEPS = [
  { key: "queued", label: "대기열" },
  { key: "submitted", label: "Hermes 접수" },
  { key: "writing", label: "작성 중" },
  { key: "render", label: "문서 생성" },
  { key: "done", label: "완료" },
] as const

export type StepKey = (typeof PROGRESS_STEPS)[number]["key"]
export type StepState = "done" | "active" | "pending" | "failed" | "question"
export type JobProgress = { steps: Array<{ key: StepKey; label: string; state: StepState }>; current: string; lastActivityAt: string | null; outputs: string[] }

type ProgressJob = { id: string; status: string; createdAt: string; events: Array<{ at: string; kind: string }> }

function jobFiles(jobId: string): { outputs: string[]; lastChange: number } {
  let dir: string
  try {
    dir = jobDir(exchangeRoot(), jobId)
  } catch {
    return { outputs: [], lastChange: 0 }
  }
  if (!existsSync(dir)) return { outputs: [], lastChange: 0 }
  let lastChange = 0
  const outputs: string[] = []
  for (const sub of ["", "outputs"]) {
    const d = path.join(dir, sub)
    if (!existsSync(d)) continue
    for (const name of readdirSync(d)) {
      const st = statSync(path.join(d, name))
      if (!st.isFile()) continue
      lastChange = Math.max(lastChange, st.mtimeMs)
      if (sub === "outputs" && name.toLowerCase().endsWith(".docx")) outputs.push(name)
    }
  }
  return { outputs: outputs.sort(), lastChange }
}

export function jobProgress(job: ProgressJob): JobProgress {
  const kinds = new Set(job.events.map((e) => e.kind))
  const files = jobFiles(job.id)
  let reached: StepKey = "queued"
  if (kinds.has("submitted")) reached = "writing"
  else if (kinds.has("claimed")) reached = "submitted"
  if (files.outputs.length) reached = "render"
  if (kinds.has("artifact")) reached = "done"

  let current: string
  let state: StepState = "active"
  switch (job.status) {
    case "queued": current = kinds.has("draft_retry") ? "초안 생성을 한 번 더 시도합니다" : "앞선 요청이 끝나기를 기다리고 있습니다"; reached = "queued"; break
    case "running": current = files.outputs.length ? `DOCX 초안을 만들었습니다: ${files.outputs.join(", ")} · Hermes가 결과를 검사·수정하고 있습니다` : kinds.has("submitted") ? "Hermes가 자료를 읽고 문서를 작성하고 있습니다" : "Hermes에 요청을 보내고 있습니다"; break
    case "succeeded": current = "문서 작성이 끝났습니다"; reached = "done"; state = "done"; break
    case "needs_clarification": current = "Hermes가 확인할 내용을 물었습니다. 아래 답변을 보고 이어서 요청하세요"; state = "question"; break
    case "cancelled": current = "요청을 취소했습니다"; state = "failed"; break
    case "unknown_execution": current = "Hermes 실행 상태를 확인할 수 없습니다"; state = "failed"; break
    default: current = job.status === "failed" ? "작업이 실패했습니다" : "작업이 중단되었습니다"; state = "failed"
  }
  const at = PROGRESS_STEPS.findIndex((s) => s.key === reached)
  const steps = PROGRESS_STEPS.map((s, i) => ({ key: s.key, label: s.label, state: (i < at ? "done" : i === at ? state : "pending") as StepState }))
  const lastEvent = job.events.at(-1)?.at ?? job.createdAt
  const lastActivityAt = files.lastChange > Date.parse(lastEvent) ? new Date(files.lastChange).toISOString() : lastEvent
  return { steps, current, lastActivityAt, outputs: files.outputs }
}
