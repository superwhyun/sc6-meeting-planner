"use client"

import { useCallback, useEffect, useState } from "react"
import type React from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { Contribution } from "@/lib/meeting-workflow/contributions"
import { SESSION_DEFAULTS, SESSION_LABELS, meetingGroupType, meetingInputSchema, type AgendaItem, type Meeting, type MeetingInput, type TimetableSlot } from "@/lib/meeting-workflow/schemas"
import { meetingDays, timetableGrid } from "@/lib/meeting-workflow/timetable"
import type { MeetingWorkItemsOverview } from "@/lib/meeting-workflow/work-items"
import { cn } from "@/lib/utils"
import { GripVertical } from "lucide-react"
import { api } from "./api"
import { MeetingSessionDialog } from "./meeting-session-dialog"

type ScheduleInput = Pick<MeetingInput, "agendaItems" | "timetable" | "zoomUrl" | "zoomInfo">
type DragPayload = { itemId: string; fromKey?: string }
const weekday = (day: string) => new Intl.DateTimeFormat("ko-KR", { weekday: "short", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`))
const itemLabel = (number: string, title: string) => [number, title].filter(Boolean).join(" ")

export function MeetingScheduleEditor({ meeting, onSubmit, onDirtyChange }: { meeting: Meeting; onSubmit: (value: ScheduleInput) => Promise<{ ok: boolean; error?: string }>; onDirtyChange: (dirty: boolean) => void }) {
  const initial = useCallback(
    (agendaItems: AgendaItem[] = []): ScheduleInput => {
      const validIds = new Set(agendaItems.map((a) => a.id))
      const grid = timetableGrid(meeting).map((slot) => ({
        ...slot,
        agendaItemIds: slot.agendaItemIds.filter((id) => validIds.has(id)),
      }))
      return { agendaItems, timetable: grid, zoomUrl: meeting.zoomUrl, zoomInfo: meeting.zoomInfo }
    },
    [meeting],
  )
  const [contribItems, setContribItems] = useState<AgendaItem[]>([])
  const [value, setValue] = useState<ScheduleInput>(() => initial([]))
  const [loadingContribs, setLoadingContribs] = useState(true)
  const [error, setError] = useState("")
  const [message, setMessage] = useState("")
  const [busy, setBusy] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [editingSlot, setEditingSlot] = useState<TimetableSlot | null>(null)
  const [dragging, setDragging] = useState<DragPayload | null>(null)
  const [dragOverKey, setDragOverKey] = useState<string | null>(null)
  const [showUnassignedOnly, setShowUnassignedOnly] = useState(false)
  const meetingDates = meetingDays(meeting)
  const days = [...new Set(value.timetable.map((s) => s.date))].sort()

  useEffect(() => {
    let active = true
    const isWg = meetingGroupType(meeting) === "WG"
    Promise.all([
      api<{ contributions: Contribution[]; inputs?: Contribution[] }>(`/api/meetings/${meeting.id}/contributions`),
      isWg
        ? api<{ overview: MeetingWorkItemsOverview }>(`/api/meetings/${meeting.id}/work-items`)
        : Promise.resolve({ ok: true as const, status: 200, body: { overview: { items: [] } as unknown as MeetingWorkItemsOverview } }),
    ]).then(([cRes, wiRes]) => {
      if (!active) return
      setLoadingContribs(false)
      if (!cRes.ok) {
        setError(cRes.error)
        return
      }
      const wiMap = new Map(
        (wiRes.ok ? wiRes.body.overview.items : []).map((w) => [w.id, w]),
      )
      const list = cRes.body.inputs ?? cRes.body.contributions ?? []
      const mapped: AgendaItem[] = list.slice(0, 200).map((c) => {
        const wi = c.workItemId ? wiMap.get(c.workItemId) : undefined
        const baseTitle = c.title || c.fileName
        return {
          id: c.id,
          number: (c.number ?? "").slice(0, 80),
          title: (wi ? `[${wi.shortId}] ${baseTitle}` : baseTitle).slice(0, 500),
        }
      })
      setContribItems(mapped)
      setValue(initial(mapped))
    })
    return () => {
      active = false
    }
  }, [meeting, initial])

  const assignedCountById = new Map<string, number>()
  for (const slot of value.timetable) {
    if (!slot.enabled) continue
    for (const id of slot.agendaItemIds) assignedCountById.set(id, (assignedCountById.get(id) ?? 0) + 1)
  }
  const scheduleItems = value.agendaItems
  const unassignedCount = scheduleItems.filter((item) => (assignedCountById.get(item.id) ?? 0) === 0).length
  const visiblePaletteItems = showUnassignedOnly
    ? scheduleItems.filter((item) => (assignedCountById.get(item.id) ?? 0) === 0)
    : scheduleItems

  function edit(next: ScheduleInput) { setValue(next); setDirty(true); onDirtyChange(true); setMessage("") }
  function updateSlot(date: string, session: TimetableSlot["session"], patch: Partial<TimetableSlot>) {
    edit({ ...value, timetable: value.timetable.map((s) => s.date === date && s.session === session ? { ...s, ...patch } : s) })
  }
  function assignAgendaItem(targetDate: string, targetSession: TimetableSlot["session"], itemId: string, fromKey?: string) {
    if (!value.agendaItems.some((a) => a.id === itemId)) return
    const targetKey = `${targetDate}/${targetSession}`
    const nextTimetable = value.timetable.map((s) => {
      const k = `${s.date}/${s.session}`
      if (k === targetKey) {
        const agendaItemIds = s.agendaItemIds.includes(itemId) ? s.agendaItemIds : [...s.agendaItemIds, itemId]
        return { ...s, enabled: true, agendaItemIds }
      }
      if (fromKey && k === fromKey && k !== targetKey) {
        return { ...s, agendaItemIds: s.agendaItemIds.filter((id) => id !== itemId) }
      }
      return s
    })
    edit({ ...value, timetable: nextTimetable })
    setSelected(targetKey)
  }
  function startAgendaDrag(e: React.DragEvent, itemId: string, fromKey?: string) {
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = fromKey ? "move" : "copyMove"
      e.dataTransfer.setData("text/plain", itemId)
    }
    setDragging({ itemId, fromKey })
  }

  function reset() { setSelected(null); setEditingSlot(null); setValue(initial(contribItems)); setDirty(false); onDirtyChange(false); setError(""); setMessage("") }
  async function save(e: React.FormEvent) {
    e.preventDefault()
    const parsed = meetingInputSchema.safeParse({ ...meeting, ...value })
    if (!parsed.success) { setError(parsed.error.issues[0].message); return }
    setBusy(true)
    try {
      const result = await onSubmit(value)
      if (!result.ok) setError(result.error ?? "저장하지 못했습니다")
      else { setDirty(false); onDirtyChange(false); setError(""); setMessage("시간표를 저장했습니다.") }
    } finally { setBusy(false) }
  }
  if (!meetingDates?.length) return meetingDates === null ? <p className="text-sm">시간표는 최대 125일까지 표시할 수 있습니다. 회의 기간을 확인해 주세요.</p> : null
  return <form onSubmit={save} className="min-w-0 space-y-4 rounded-lg border p-4" aria-label="시간표 편집">
    <header><h2 className="text-lg font-semibold">회의 시간표·Zoom</h2><p className="text-sm text-muted-foreground">안건을 세션 칸으로 드래그해 배정하거나, 세션 칸을 선택해 수정 버튼을 누르세요. 수정한 내용은 시간표 저장으로 보관합니다.{meeting.timezone ? ` 시간대: ${meeting.timezone}` : ""}</p></header>
    <fieldset disabled={busy} className="min-w-0 space-y-4">
      <div className="w-full min-w-0 max-w-full overflow-x-auto rounded-xl border" tabIndex={0} aria-label="시간표 표 스크롤">
        <table className="w-full table-fixed border-separate border-spacing-0 text-sm" style={{ minWidth: 88 + days.length * 160 }} aria-label="회의 시간표">
          <thead><tr>
            <th scope="col" className="sticky left-0 z-20 w-[88px] border-b border-r bg-slate-50 px-3 py-4 text-left text-xs font-medium text-muted-foreground dark:bg-slate-900">세션</th>
            {days.map((day) => <th key={day} scope="col" className="border-b border-r bg-slate-50 p-3 text-center last:border-r-0 dark:bg-slate-900">
              <time dateTime={day} className="block font-semibold">{day.slice(5).replace("-", ".")}</time><span className="mt-1 block text-xs font-normal text-muted-foreground">({weekday(day)})</span>
              {!meetingDates.includes(day) ? <span className="block text-xs text-amber-700">저장된 이전 날짜</span> : null}
            </th>)}
          </tr></thead>
          <tbody>{SESSION_DEFAULTS.map(({ session }) => <tr key={session}>
            <th scope="row" className={cn("sticky left-0 z-10 border-b border-r bg-slate-50 px-3 py-4 text-left font-medium dark:bg-slate-900", session === "pm2" && "border-b-0", session === "pm1" && "border-t-4 border-t-muted")}>
              {SESSION_LABELS[session]}
            </th>
            {days.map((day) => {
              const slot = value.timetable.find((s) => s.date === day && s.session === session)
              const key = `${day}/${session}`
              if (!slot) return <td key={day} className="border-b border-r p-2" />
              const active = selected === key
              const isDropTarget = dragOverKey === key
              const items = slot.agendaItemIds.map((id) => value.agendaItems.find((item) => item.id === id)).filter((item) => !!item)
              return <td key={day} className={cn("border-b border-r p-1.5 align-top last:border-r-0", session === "pm2" && "border-b-0", session === "pm1" && "border-t-4 border-t-muted")}>
                <div
                  data-testid={`slot-${day}-${session}`}
                  onDragOver={(e) => {
                    if (!dragging && !e.dataTransfer?.types?.includes("text/plain")) return
                    e.preventDefault()
                    if (e.dataTransfer) e.dataTransfer.dropEffect = dragging?.fromKey ? "move" : "copy"
                    if (dragOverKey !== key) setDragOverKey(key)
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOverKey((cur) => cur === key ? null : cur)
                  }}
                  onDrop={(e) => {
                    e.preventDefault()
                    const itemId = e.dataTransfer?.getData("text/plain") || dragging?.itemId
                    setDragOverKey(null)
                    if (itemId) assignAgendaItem(day, session, itemId, dragging?.fromKey)
                    setDragging(null)
                  }}
                  className={cn(
                    "relative min-h-32 rounded-lg border border-transparent transition-colors",
                    isDropTarget
                      ? "border-dashed border-blue-500 bg-blue-50/80 ring-2 ring-blue-400 dark:bg-blue-950/40"
                      : active
                        ? "border-blue-500 bg-blue-50 ring-1 ring-blue-500 dark:bg-blue-950/30"
                        : slot.enabled
                          ? "bg-slate-50 dark:bg-slate-900"
                          : "hover:bg-muted/60",
                  )}
                >
                  <button type="button" aria-label={`${day} ${SESSION_LABELS[session]} 선택`} aria-pressed={active} onClick={() => setSelected(key)} className="min-h-32 w-full rounded-lg px-3 pb-10 pt-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
                    <span className={cn("mb-2 block text-xs tabular-nums", slot.enabled ? "text-blue-700 dark:text-blue-300" : "text-muted-foreground")}>{slot.start}–{slot.end}</span>
                    {slot.enabled ? <>
                      {slot.group ? <span className="mb-1 block truncate text-xs font-semibold" title={slot.group}>{slot.group}</span> : null}
                      {items.length ? items.map((item) => (
                        <Tooltip key={item.id}>
                          <TooltipTrigger asChild>
                            <span
                              draggable={!busy}
                              onDragStart={(e) => {
                                e.stopPropagation()
                                startAgendaDrag(e, item.id, key)
                              }}
                              onDragEnd={() => { setDragging(null); setDragOverKey(null) }}
                              className="mb-1 block cursor-grab truncate rounded bg-background/80 px-1.5 py-0.5 text-xs font-medium active:cursor-grabbing"
                              title={itemLabel(item.number, item.title)}
                            >
                              {itemLabel(item.number, item.title)}
                            </span>
                          </TooltipTrigger>
                          <TooltipContent className="max-w-xs break-words">
                            {itemLabel(item.number, item.title)}
                          </TooltipContent>
                        </Tooltip>
                      )) : <span className="block text-xs text-muted-foreground">배정된 안건 없음</span>}
                      {slot.notes ? <span className="mt-1 block line-clamp-2 whitespace-pre-wrap break-words text-xs text-muted-foreground">{slot.notes}</span> : null}
                    </> : <span className="block text-xs text-muted-foreground">미사용</span>}
                  </button>
                  {active ? <Button type="button" size="sm" className="absolute bottom-2 right-2 h-7 px-3 text-xs" aria-label={`${day} ${SESSION_LABELS[session]} 수정`} onClick={() => setEditingSlot(slot)}>수정</Button> : null}
                </div>
              </td>
            })}
          </tr>)}</tbody>
        </table>
      </div>
      <section className="space-y-2 rounded-lg border p-3" aria-label="안건 배정">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-medium">안건 배정 ({scheduleItems.length}개)</h3>
            <span className="text-xs text-muted-foreground">세션 칸으로 드래그해 배정하세요.</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {scheduleItems.length > 0 ? (
              <Button type="button" size="sm" variant={showUnassignedOnly ? "default" : "outline"} onClick={() => setShowUnassignedOnly((v) => !v)}>
                미배정만 보기 ({unassignedCount})
              </Button>
            ) : null}
          </div>
        </div>
        {visiblePaletteItems.length ? (
          <div className="grid max-h-60 gap-2 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">
            {visiblePaletteItems.map((item) => {
              const count = assignedCountById.get(item.id) ?? 0
              const fullText = itemLabel(item.number, item.title) || "제목 없는 안건"
              return (
                <Tooltip key={item.id}>
                  <TooltipTrigger asChild>
                    <div
                      draggable={!busy}
                      data-testid={`agenda-chip-${item.id}`}
                      onDragStart={(e) => startAgendaDrag(e, item.id)}
                      onDragEnd={() => { setDragging(null); setDragOverKey(null) }}
                      title={fullText}
                      className={cn(
                        "flex cursor-grab items-center gap-2 rounded-md border px-2.5 py-2 text-xs transition-colors active:cursor-grabbing",
                        count > 0 ? "bg-muted/40" : "bg-background hover:bg-muted/30",
                      )}
                    >
                      <GripVertical className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      {item.number ? <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-semibold dark:bg-slate-800">{item.number}</span> : null}
                      <span className="min-w-0 flex-1 truncate font-medium">{item.title || "제목 없는 안건"}</span>
                      <span className={cn("shrink-0 rounded px-1.5 py-0.5 text-[11px]", count > 0 ? "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300" : "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300")}>
                        {count > 0 ? `${count}세션` : "미배정"}
                      </span>
                    </div>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-xs break-words">
                    {fullText}
                  </TooltipContent>
                </Tooltip>
              )
            })}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            {loadingContribs
              ? "Input Contribution 문서 목록을 불러오는 중…"
              : scheduleItems.length
                ? "미배정 안건이 없습니다."
                : "등록된 기고서가 없습니다. Input Contribution 탭에서 문서를 등록하면 여기에 표시됩니다."}
          </p>
        )}
      </section>
      <div className="grid gap-3 rounded-lg border p-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="schedule-zoom">Zoom·온라인 회의 링크</Label>
          <Input id="schedule-zoom" type="url" value={value.zoomUrl} onChange={(e) => edit({ ...value, zoomUrl: e.target.value })} placeholder="https://…" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="schedule-zoom-info">회의 ID·암호·접속 안내</Label>
          <Input id="schedule-zoom-info" value={value.zoomInfo} onChange={(e) => edit({ ...value, zoomInfo: e.target.value })} />
        </div>
      </div>
    </fieldset>
    {editingSlot ? <MeetingSessionDialog key={`${editingSlot.date}/${editingSlot.session}`} slot={editingSlot} agendaItems={value.agendaItems.filter((item) => scheduleItems.includes(item) || editingSlot.agendaItemIds.includes(item.id))} onClose={() => setEditingSlot(null)} onApply={(slot) => { updateSlot(slot.date, slot.session, slot); setEditingSlot(null) }} /> : null}
    {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
    {message ? <p role="status" className="text-sm text-green-700">{message}</p> : null}
    <div className="flex flex-wrap items-center gap-2"><Button type="submit" disabled={busy}>{busy ? "저장 중…" : "시간표 저장"}</Button><Button type="button" variant="outline" disabled={busy || !dirty} onClick={reset}>변경 취소</Button>{dirty ? <span className="text-sm text-amber-700">저장하지 않은 변경사항이 있습니다.</span> : null}</div>
  </form>
}
