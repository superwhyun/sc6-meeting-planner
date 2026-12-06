import { EventType, PROTOCOL_VERSION, type AGUIEvent } from "@ag-ui/core"
import { EventSchemas } from "@ag-ui/core/schemas"

import { clarificationFor, jobSnapshotSchema } from "@/lib/meeting-workflow/agent/ag-ui"
import { getJob, TERMINAL } from "@/lib/meeting-workflow/agent/jobs"
import { jobProgress } from "@/lib/meeting-workflow/agent/progress"
import { parseId, route } from "@/lib/meeting-workflow/http"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const GET = route<{ meetingId: string; jobId: string }>((req, params) => {
  const meetingId = parseId(params.meetingId)
  const jobId = parseId(params.jobId)
  const initialJob = getJob(meetingId, jobId)
  const ids = { threadId: `${meetingId}:${initialJob.task}`, runId: jobId }
  const encoder = new TextEncoder()
  let cleanup = () => {}

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let timer: ReturnType<typeof setInterval> | undefined
      let previous = ""
      let lastWrite = Date.now()
      const write = (frame: string) => {
        controller.enqueue(encoder.encode(frame))
        lastWrite = Date.now()
      }
      const send = (event: AGUIEvent) => write(`data: ${JSON.stringify(EventSchemas.parse(event))}\n\n`)
      const close = () => {
        cleanup()
        controller.close()
      }
      cleanup = () => {
        clearInterval(timer)
        req.signal.removeEventListener("abort", close)
      }
      if (req.signal.aborted) return close()
      req.signal.addEventListener("abort", close, { once: true })

      function update(job: typeof initialJob) {
        const clarification = clarificationFor(job)
        const snapshot = jobSnapshotSchema.parse({ jobId, status: job.status, startedAt: job.startedAt, progress: jobProgress(job), clarification, error: job.error })
        const serialized = JSON.stringify(snapshot)
        if (serialized !== previous) {
          send({ type: EventType.STATE_SNAPSHOT, snapshot })
          previous = serialized
        } else if (Date.now() - lastWrite >= 15000) {
          write(": keep-alive\n\n")
        }
        if (!TERMINAL.includes(job.status)) return false

        if (clarification) {
          send({ type: EventType.MESSAGES_SNAPSHOT, messages: [
            { id: `${jobId}:request`, role: "user", content: job.instruction },
            { id: `${jobId}:reply`, role: "assistant", content: clarification.message },
          ] })
          send({ type: EventType.RUN_FINISHED, ...ids, outcome: { type: "interrupt", interrupts: [clarification] } })
        } else if (job.status === "succeeded") send({ type: EventType.RUN_FINISHED, ...ids, outcome: { type: "success" } })
        else send({ type: EventType.RUN_ERROR, code: job.status, message: job.error ?? snapshot.progress.current })
        close()
        return true
      }

      function poll(job?: typeof initialJob) {
        try {
          return update(job ?? getJob(meetingId, jobId))
        } catch (error) {
          console.error("[v0] Hermes 작업 이벤트 조회 실패:", error)
          send({ type: EventType.RUN_ERROR, code: "stream_error", message: "작업 상태를 불러오지 못했습니다." })
          close()
          return true
        }
      }

      send({ type: EventType.RUN_STARTED, ...ids, parentRunId: initialJob.parentJobId ?? undefined, protocolVersion: PROTOCOL_VERSION })
      if (!poll(initialJob)) timer = setInterval(poll, 750)
    },
    cancel() { cleanup() },
  })

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  })
})
