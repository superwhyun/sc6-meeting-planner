import { ResumeEntrySchema } from "@ag-ui/core/schemas"
import { z } from "zod"

import type { AgentJob } from "./jobs.ts"
import { clarificationQuestions } from "./prompt.ts"

const clarificationSchema = z.object({
  id: z.string().min(1),
  reason: z.literal("input_required"),
  message: z.string().min(1),
  responseSchema: z.object({ type: z.literal("string"), minLength: z.number(), maxLength: z.number() }),
})
const singleResumeSchema = ResumeEntrySchema.array().length(1)

export const jobSnapshotSchema = z.object({
  jobId: z.string().uuid(),
  status: z.enum(["queued", "running", "succeeded", "needs_clarification", "failed", "cancelled", "interrupted", "unknown_execution"]),
  startedAt: z.string().nullable(),
  progress: z.object({
    steps: z.array(z.object({
      key: z.enum(["queued", "submitted", "writing", "render", "done"]),
      label: z.string(),
      state: z.enum(["done", "active", "pending", "failed", "question"]),
    })).nonempty(),
    current: z.string(),
    lastActivityAt: z.string().nullable(),
    outputs: z.array(z.string()),
  }),
  clarification: clarificationSchema.nullable(),
  error: z.string().nullable().optional(),
})

type Clarification = z.infer<typeof clarificationSchema>
export type JobSnapshot = z.infer<typeof jobSnapshotSchema>
export type PendingClarification = Pick<AgentJob, "task" | "createdAt" | "error" | "generationMode"> & {
  jobId: string
  clarification: Clarification
}

export function clarificationFor(job: Pick<AgentJob, "id" | "status" | "result" | "generationMode">): Clarification | null {
  if (job.generationMode === "draft" || (job.generationMode === "final" && job.status !== "needs_clarification")) return null
  if (job.status !== "needs_clarification" && job.status !== "failed") return null
  const questions = clarificationQuestions(job.result?.clarifications)
  const summary = job.status === "needs_clarification" || job.result?.status === "needs_clarification" ? job.result?.summary_ko?.trim() : ""
  const message = questions.join("\n") || summary
  if (!message) return null
  return {
    id: `${job.id}:clarification`,
    reason: "input_required",
    message,
    responseSchema: { type: "string", minLength: 1, maxLength: 12000 },
  }
}

export function clarificationAnswer(job: AgentJob, resume: unknown): string | null {
  const question = clarificationFor(job)
  const parsed = singleResumeSchema.safeParse(resume)
  if (!question || !parsed.success) return null
  const [entry] = parsed.data
  if (entry.interruptId !== question.id || entry.status !== "resolved" || typeof entry.payload !== "string") return null
  return entry.payload.trim() || null
}
