import { clarificationFor, type JobSnapshot, type JobStreamEvent } from "@/lib/meeting-workflow/agent/ag-ui"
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
      const send = (event: JobStreamEvent) => write(`data: ${JSON.stringify(event)}\n\n`)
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
        const snapshot: JobSnapshot = { jobId, status: job.status, startedAt: job.startedAt, progress: jobProgress(job), clarification }
        const serialized = JSON.stringify(snapshot)
        if (serialized !== previous) {
          send({ type: "STATE_SNAPSHOT", snapshot })
          previous = serialized
        } else if (Date.now() - lastWrite >= 15000) {
          write(": keep-alive\n\n")
        }
        if (!TERMINAL.includes(job.status)) return false

        if (clarification) {
          send({ type: "MESSAGES_SNAPSHOT", messages: [
            { id: `${jobId}:request`, role: "user", content: job.instruction },
            { id: `${jobId}:reply`, role: "assistant", content: clarification.message },
          ] })
          send({ type: "RUN_FINISHED", ...ids, outcome: { type: "interrupt", interrupts: [clarification] } })
        } else if (job.status === "succeeded") send({ type: "RUN_FINISHED", ...ids, outcome: { type: "success" } })
        else send({ type: "RUN_ERROR", code: job.status, message: job.error ?? snapshot.progress.current })
        close()
        return true
      }

      function poll(job?: typeof initialJob) {
        try {
          return update(job ?? getJob(meetingId, jobId))
        } catch (error) {
          console.error("[v0] Hermes 작업 이벤트 조회 실패:", error)
          send({ type: "RUN_ERROR", code: "stream_error", message: "작업 상태를 불러오지 못했습니다." })
          close()
          return true
        }
      }

      send({ type: "RUN_STARTED", ...ids, parentRunId: initialJob.parentJobId ?? undefined })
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
