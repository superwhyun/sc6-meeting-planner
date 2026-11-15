"use client"

import { useState } from "react"

import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { MEETING_DECISION_FIELDS, type Meeting, type MeetingDecisionKey } from "@/lib/meeting-workflow/schemas"
import { cn } from "@/lib/utils"
import { api } from "./api"

type FieldState = "saving" | "saved" | "error"

/**
 * Meeting Minutes 탭 "기고서 외 결정": 기고서와 상관없이 회의에서 정해지는 항목(차기 회의, 임명, 리에종, 회람, 감사 등).
 * 칸을 벗어나면 자동 저장. Recommendations·Resolutions·Minutes 작성에 쓰인다.
 */
export function MeetingDecisions({ meeting, disabled, onMeetingChange, isWG }: { meeting: Meeting; disabled: boolean; onMeetingChange?: (meeting: Meeting) => void; isWG: boolean }) {
  const [local, setLocal] = useState<Partial<Record<MeetingDecisionKey, string>>>({})
  const [state, setState] = useState<Partial<Record<MeetingDecisionKey, FieldState>>>({})
  const saved = (key: MeetingDecisionKey) => meeting.meetingDecisions?.[key] ?? ""
  const value = (key: MeetingDecisionKey) => local[key] ?? saved(key)
  async function save(key: MeetingDecisionKey) {
    const next = local[key]
    if (next === undefined || next === saved(key)) return
    setState((s) => ({ ...s, [key]: "saving" }))
    const res = await api<{ meeting: Meeting }>(`/api/meetings/${meeting.id}/decisions`, { method: "PUT", json: { key, value: next } })
    if (!res.ok) {
      console.error("[v0] 결정 저장 실패:", res.error)
      setState((s) => ({ ...s, [key]: "error" }))
      return
    }
    onMeetingChange?.(res.body.meeting)
    setLocal((all) => {
      const { [key]: _done, ...rest } = all
      return rest
    })
    setState((s) => ({ ...s, [key]: "saved" }))
  }
  const fields = MEETING_DECISION_FIELDS.filter((f) => isWG || !("wgOnly" in f && f.wgOnly))
  const filled = fields.filter((f) => value(f.key).trim()).length
  return (
    <section className="space-y-3 rounded-lg border p-4" aria-label="기고서 외 결정" data-testid="meeting-decisions">
      <div>
        <h3 className="font-medium">기고서 외 결정 ({filled}/{fields.length}건 기록)</h3>
        <p className="text-xs text-muted-foreground">기고서와 상관없이 회의에서 정한 것들입니다. 빠지기 쉬운 결의 항목이니 해당하는 칸을 채우세요(없으면 비워 두기). 칸을 벗어나면 자동 저장됩니다.</p>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {fields.map((f) => {
          const st = state[f.key]
          return (
            <div key={f.key} className="space-y-1">
              <div className="flex items-baseline justify-between gap-2">
                <Label htmlFor={`decision-${f.key}`} className="text-sm">{f.label}</Label>
                <span className="text-xs text-muted-foreground" role="status">{st === "saving" ? "저장 중…" : st === "saved" ? "저장됨" : st === "error" ? <span className="text-red-600">저장 실패</span> : ""}</span>
              </div>
              <Textarea id={`decision-${f.key}`} rows={3} maxLength={4000} placeholder={f.hint} value={value(f.key)} disabled={disabled}
                className={cn(value(f.key).trim() ? "border-green-300 dark:border-green-900" : "")}
                onChange={(e) => setLocal((all) => ({ ...all, [f.key]: e.target.value }))} onBlur={() => void save(f.key)} />
            </div>
          )
        })}
      </div>
    </section>
  )
}
