"use client"

import { useState } from "react"

import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { isContribution } from "@/lib/meeting-workflow/agenda-items"
import type { Meeting } from "@/lib/meeting-workflow/schemas"
import { api } from "./api"

type Note = { discussion: string; outputDocs: string }
type RowState = "saving" | "saved" | "error"

/** Meeting Minutes 탭: Final Agenda에서 올린 WG 문서 목록의 기고서마다 논의 내용과 Output N-Doc을 기록한다. 칸을 벗어나면 자동 저장. */
export function MeetingMinutesNotes({ meeting, disabled, onMeetingChange }: { meeting: Meeting; disabled: boolean; onMeetingChange?: (meeting: Meeting) => void }) {
  const [local, setLocal] = useState<Record<string, Note>>({})
  const [state, setState] = useState<Record<string, RowState>>({})
  const saved = (id: string): Note => {
    const item = meeting.agendaItems.find((a) => a.id === id)
    return { discussion: item?.discussion ?? "", outputDocs: item?.outputDocs ?? "" }
  }
  const value = (id: string): Note => local[id] ?? saved(id)
  function change(id: string, patch: Partial<Note>) {
    setLocal((all) => ({ ...all, [id]: { ...value(id), ...patch } }))
  }
  async function save(id: string) {
    const next = local[id]
    if (!next) return
    const prev = saved(id)
    if (next.discussion === prev.discussion && next.outputDocs === prev.outputDocs) return
    setState((s) => ({ ...s, [id]: "saving" }))
    const res = await api<{ meeting: Meeting }>(`/api/meetings/${meeting.id}/agenda-notes`, { method: "PUT", json: { itemId: id, ...next } })
    if (!res.ok) {
      console.error("[v0] 논의 내용 저장 실패:", res.error)
      setState((s) => ({ ...s, [id]: "error" }))
      return
    }
    onMeetingChange?.(res.body.meeting)
    setLocal((all) => {
      const { [id]: _done, ...rest } = all
      return rest
    })
    setState((s) => ({ ...s, [id]: "saved" }))
  }
  // 시간표용 안건 목록에는 Work Items 프로젝트도 섞여 있으므로 문서번호(N…)인 기고서만 보여준다.
  const items = meeting.agendaItems.filter((a) => isContribution(a.number))
  const recorded = items.filter((a) => (a.discussion ?? "").trim() || (a.outputDocs ?? "").trim()).length
  return (
    <section className="space-y-3 rounded-lg border p-4" aria-label="기고서별 논의 기록" data-testid="minutes-notes">
      <div>
        <h3 className="font-medium">기고서별 논의 기록 {items.length ? `(${recorded}/${items.length}건 기록)` : ""}</h3>
        <p className="text-xs text-muted-foreground">칸을 벗어나면 자동 저장됩니다. 여기 적은 논의 내용과 Output N-Doc은 Meeting Minutes와 Recommendations 작성에 쓰입니다.</p>
      </div>
      {items.length === 0 ? (
        <p className="text-sm text-amber-700">기고서 목록이 없습니다. Final Agenda 탭에서 WG 문서 목록 CSV를 올리면 여기에 나옵니다.</p>
      ) : (
        <ul className="space-y-3">
          {items.map((item) => {
            const v = value(item.id)
            const st = state[item.id]
            return (
              <li key={item.id} className="space-y-2 rounded border p-3">
                <div className="flex flex-wrap items-baseline gap-2 text-sm">
                  <span className="font-semibold">{item.number}</span>
                  <span className="min-w-0 flex-1 break-words">{item.title}</span>
                  <span className="text-xs text-muted-foreground" role="status">{st === "saving" ? "저장 중…" : st === "saved" ? "저장됨" : st === "error" ? <span className="text-red-600">저장 실패 — 다시 시도하세요</span> : ""}</span>
                </div>
                <Textarea aria-label={`${item.number} 논의 내용`} rows={3} maxLength={4000} placeholder="논의 내용 (합의 사항, 요청, 코멘트 등)" value={v.discussion} disabled={disabled} onChange={(e) => change(item.id, { discussion: e.target.value })} onBlur={() => void save(item.id)} />
                <Input aria-label={`${item.number} Output N-Doc`} maxLength={300} placeholder="Output N-Doc (예: N604, 여러 개면 쉼표로)" value={v.outputDocs} disabled={disabled} onChange={(e) => change(item.id, { outputDocs: e.target.value })} onBlur={() => void save(item.id)} />
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
