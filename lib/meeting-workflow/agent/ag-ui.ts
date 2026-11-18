import type { AgentJob, JobStatus } from "./jobs.ts"
import type { JobProgress } from "./progress.ts"

type Clarification = {
  id: string
  reason: "input_required"
  message: string
  responseSchema: { type: "string"; minLength: number; maxLength: number }
}

export function clarificationFor(job: Pick<AgentJob, "id" | "status" | "result">): Clarification | null {
  if (job.status !== "needs_clarification") return null
  const questions = job.result?.clarifications?.map(({ question }) => question.trim()).filter(Boolean)
  const message = questions?.join("\n") || job.result?.summary_ko?.trim()
  if (!message) return null
  return {
    id: `${job.id}:clarification`,
    reason: "input_required",
    message,
    responseSchema: { type: "string", minLength: 1, maxLength: 12000 },
  }
}

export type JobSnapshot = {
  jobId: string
  status: JobStatus
  startedAt: string | null
  progress: JobProgress
  clarification: Clarification | null
}

type RunIds = { threadId: string; runId: string }

export type JobStreamEvent =
  | ({ type: "RUN_STARTED"; parentRunId?: string } & RunIds)
  | { type: "STATE_SNAPSHOT"; snapshot: JobSnapshot }
  | { type: "MESSAGES_SNAPSHOT"; messages: Array<{ id: string; role: "user" | "assistant"; content: string }> }
  | ({ type: "RUN_FINISHED"; outcome: { type: "success" } | { type: "interrupt"; interrupts: [Clarification] } } & RunIds)
  | { type: "RUN_ERROR"; message: string; code: string }

export function clarificationAnswer(job: AgentJob, resume: unknown): string | null {
  const question = clarificationFor(job)
  if (!question || !Array.isArray(resume) || resume.length !== 1) return null
  const [entry] = resume
  if (entry?.interruptId !== question.id || entry.status !== "resolved" || typeof entry.payload !== "string") return null
  return entry.payload.trim() || null
}
