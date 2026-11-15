"use client"

import { useEffect, useState } from "react"

import type { JobProgress } from "@/lib/meeting-workflow/agent/progress"
import { cn } from "@/lib/utils"
import { Check, Circle, HelpCircle, Loader2, X } from "lucide-react"

function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}초`
  const m = Math.floor(s / 60)
  return m < 60 ? `${m}분 ${s % 60}초` : `${Math.floor(m / 60)}시간 ${m % 60}분`
}

const ICON = {
  done: <Check className="h-3.5 w-3.5" aria-hidden="true" />,
  active: <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />,
  pending: <Circle className="h-3 w-3" aria-hidden="true" />,
  failed: <X className="h-3.5 w-3.5" aria-hidden="true" />,
  question: <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />,
}
const STATE_TEXT = { done: "완료", active: "진행 중", pending: "대기", failed: "중단", question: "질문" }

/** 요청 진행 단계: 대기열 → Hermes 접수 → 자료 읽기 → 템플릿 확인 → 문서 생성 → 결과 검토 → 완료. */
export function JobProgressView({ progress, startedAt, createdAt, active }: { progress: JobProgress; startedAt: string | null; createdAt: string; active: boolean }) {
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    if (!active) return
    const first = setTimeout(() => setNow(Date.now()), 0)
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => { clearTimeout(first); clearInterval(timer) }
  }, [active])
  const current = progress.steps.find((s) => s.state !== "done") ?? progress.steps.at(-1)!
  return <div className="space-y-2" data-testid="job-progress" data-step={current.key}>
    <ol aria-label="진행 단계" className="flex flex-wrap items-center gap-x-1 gap-y-2">
      {progress.steps.map((step, i) => <li key={step.key} className="flex items-center gap-1" aria-current={step.state === "active" ? "step" : undefined}>
        {i ? <span aria-hidden="true" className={cn("h-px w-3 sm:w-5", step.state === "pending" ? "bg-border" : "bg-blue-400")} /> : null}
        <span className={cn("flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs",
          step.state === "done" && "border-blue-200 bg-blue-50 text-blue-800 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-200",
          step.state === "active" && "border-blue-500 bg-blue-600 font-medium text-white",
          step.state === "pending" && "border-border text-muted-foreground",
          step.state === "failed" && "border-red-300 bg-red-50 text-red-700 dark:bg-red-950/30",
          step.state === "question" && "border-amber-300 bg-amber-50 text-amber-800 dark:bg-amber-950/30")}>
          {ICON[step.state]}{step.label}<span className="sr-only"> ({STATE_TEXT[step.state]})</span>
        </span>
      </li>)}
    </ol>
    <p className="text-sm" role={active ? "status" : undefined}>{progress.current}</p>
    {active && now !== null ? <p className="text-xs text-muted-foreground">
      경과 {duration(now - Date.parse(startedAt ?? createdAt))}
      {progress.lastActivityAt ? ` · 마지막 활동 ${duration(now - Date.parse(progress.lastActivityAt))} 전` : ""}
    </p> : null}
  </div>
}
