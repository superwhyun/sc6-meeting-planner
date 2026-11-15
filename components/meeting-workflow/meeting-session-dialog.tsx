"use client"

import { useState } from "react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { SESSION_LABELS, timetableSlotSchema, type AgendaItem, type TimetableSlot } from "@/lib/meeting-workflow/schemas"

export function MeetingSessionDialog({ slot, agendaItems, onApply, onClose }: { slot: TimetableSlot; agendaItems: AgendaItem[]; onApply: (slot: TimetableSlot) => void; onClose: () => void }) {
  const [draft, setDraft] = useState<TimetableSlot>(() => ({ ...slot, enabled: true }))
  const [error, setError] = useState("")
  function apply() {
    const parsed = timetableSlotSchema.safeParse(draft)
    if (!parsed.success) { setError(parsed.error.issues[0].message); return }
    onApply(parsed.data)
  }
  return <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
    <DialogContent className="max-h-[85dvh] overflow-y-auto">
      <DialogHeader><DialogTitle>세션 수정</DialogTitle><DialogDescription>{slot.date} · {SESSION_LABELS[slot.session]}의 시간·그룹·안건을 수정하세요.</DialogDescription></DialogHeader>
      <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />이 세션 사용</label>
      <div className="grid grid-cols-2 gap-3"><div className="space-y-1"><Label htmlFor="session-start">시작</Label><Input id="session-start" type="time" value={draft.start} onChange={(e) => setDraft({ ...draft, start: e.target.value })} /></div><div className="space-y-1"><Label htmlFor="session-end">종료</Label><Input id="session-end" type="time" value={draft.end} onChange={(e) => setDraft({ ...draft, end: e.target.value })} /></div></div>
      <div className="space-y-1"><Label htmlFor="session-group">그룹</Label><Input id="session-group" value={draft.group ?? ""} placeholder="예: WG 7, WG 1 & WG 7 Joint meeting" onChange={(e) => setDraft({ ...draft, group: e.target.value })} /><p className="text-xs text-muted-foreground">비워 두면 회의의 작업반이 들어갑니다.</p></div>
      <fieldset className="min-w-0 space-y-2 rounded-lg border p-3"><legend className="px-1 text-sm font-medium">안건 선택</legend>
        {agendaItems.length ? <div className="max-h-60 space-y-1 overflow-y-auto pr-1">{agendaItems.map((item) => <label key={item.id} className="flex items-start gap-2 rounded p-1 text-sm hover:bg-muted"><input type="checkbox" className="mt-1" checked={draft.agendaItemIds.includes(item.id)} onChange={(e) => setDraft({ ...draft, agendaItemIds: e.target.checked ? [...draft.agendaItemIds, item.id] : draft.agendaItemIds.filter((id) => id !== item.id) })} /><span className="break-words">{[item.number, item.title].filter(Boolean).join(" ") || "제목 없는 안건"}</span></label>)}</div> : <p className="text-sm text-muted-foreground">등록된 안건이 없습니다. 아래 메모에 입력하거나 시간표 아래의 안건 목록에서 추가하세요.</p>}
      </fieldset>
      <div className="space-y-1"><Label htmlFor="session-notes">추가 안건·메모</Label><Textarea id="session-notes" rows={3} value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} /></div>
      {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
      <DialogFooter><Button type="button" variant="outline" onClick={onClose}>취소</Button><Button type="button" onClick={apply}>적용</Button></DialogFooter>
    </DialogContent>
  </Dialog>
}
