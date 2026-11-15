"use client"

import { useCallback, useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import type { Meeting } from "@/lib/meeting-workflow/schemas"
import type {
  MeetingWorkItemView,
  MeetingWorkItemsOverview,
  WorkItemCategory,
  WorkItemMeetingStatus,
} from "@/lib/meeting-workflow/work-items"
import { formatLocalDateTime } from "@/lib/meeting-workflow/format"
import { cn } from "@/lib/utils"
import { ChevronDown, ChevronRight, ExternalLink, ListPlus, RefreshCw, Settings2 } from "lucide-react"
import { api } from "./api"

type Props = {
  meeting: Meeting
  onMeetingChange?: (meeting: Meeting) => void
}

type FilterKey = "all" | "joint" | "active" | "pwi" | "deadline"

const WORK_ITEM_MEETING_STATUSES: readonly WorkItemMeetingStatus[] = [
  "",
  "discussed",
  "agreed",
  "progressed",
  "extended",
  "hold",
]

const WORK_ITEM_MEETING_STATUS_LABELS: Record<WorkItemMeetingStatus, string> = {
  "": "미정",
  discussed: "논의 완료",
  agreed: "합의 (Agreed)",
  progressed: "단계 승격 (Progressed)",
  extended: "기한 연장 (Extended)",
  hold: "보류 (Hold)",
}

const CATEGORY_LABELS: Record<string, string> = {
  joint: "Joint",
  active: "Active",
  pwi: "PWI",
  excluded: "제외",
}

export function MeetingWorkItems({ meeting, onMeetingChange }: Props) {
  const [overview, setOverview] = useState<MeetingWorkItemsOverview | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [agendaSyncing, setAgendaSyncing] = useState(false)
  const [savingId, setSavingId] = useState<string | null>(null)
  const [open, setOpen] = useState(true)
  const [configOpen, setConfigOpen] = useState(false)
  const [spreadsheetUrl, setSpreadsheetUrl] = useState("")
  const [sheetName, setSheetName] = useState("")
  const [filter, setFilter] = useState<FilterKey>("all")
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({})
  const [message, setMessage] = useState("")
  const [error, setError] = useState("")

  const applyOverview = useCallback((next: MeetingWorkItemsOverview) => {
    setOverview(next)
    setSpreadsheetUrl(next.source.spreadsheetUrl)
    setSheetName(next.source.sheetName)
    const drafts: Record<string, string> = {}
    for (const item of next.items) drafts[item.id] = item.decisionNote
    setNoteDrafts(drafts)
  }, [])

  useEffect(() => {
    let active = true
    api<{ overview: MeetingWorkItemsOverview }>(`/api/meetings/${meeting.id}/work-items`).then((res) => {
      if (!active) return
      if (res.ok) {
        applyOverview(res.body.overview)
        setError("")
      } else {
        setError(res.error)
      }
    })
    return () => {
      active = false
    }
  }, [meeting.id, meeting.startDate, meeting.group, meeting.version, applyOverview])

  async function handleSync() {
    if (syncing) return
    setSyncing(true)
    setMessage("")
    setError("")
    const res = await api<{ overview: MeetingWorkItemsOverview }>(`/api/meetings/${meeting.id}/work-items`, {
      method: "POST",
      json: { action: "sync", spreadsheetUrl, sheetName },
    })
    setSyncing(false)
    if (res.ok) {
      applyOverview(res.body.overview)
      setConfigOpen(false)
      setOpen(true)
      setMessage(`Google Sheet(${res.body.overview.source.sheetName})에서 Work Item ${res.body.overview.counts.total}건을 불러왔습니다.`)
    } else {
      setError(res.error)
    }
  }

  async function handleSyncAgenda() {
    if (agendaSyncing) return
    setAgendaSyncing(true)
    setMessage("")
    setError("")
    const res = await api<{
      overview: MeetingWorkItemsOverview
      meeting: Meeting
      addedCount: number
      updatedCount: number
    }>(`/api/meetings/${meeting.id}/work-items`, {
      method: "POST",
      json: { action: "sync_agenda" },
    })
    setAgendaSyncing(false)
    if (res.ok) {
      applyOverview(res.body.overview)
      onMeetingChange?.(res.body.meeting)
      setMessage(
        res.body.addedCount > 0 || res.body.updatedCount > 0
          ? `회의 안건 목록에 Work Item 안건을 반영했습니다. (추가 ${res.body.addedCount}건 · 갱신 ${res.body.updatedCount}건)`
          : "이미 모든 Work Item 안건이 회의 안건 목록에 반영되어 있습니다.",
      )
    } else {
      setError(res.error)
    }
  }

  async function updateItem(
    item: MeetingWorkItemView,
    patch: { category?: WorkItemCategory; status?: WorkItemMeetingStatus; decisionNote?: string },
  ) {
    setSavingId(item.id)
    setError("")
    const res = await api<{ overview: MeetingWorkItemsOverview }>(`/api/meetings/${meeting.id}/work-items`, {
      method: "PUT",
      json: { workItemId: item.id, ...patch },
    })
    setSavingId(null)
    if (res.ok) {
      applyOverview(res.body.overview)
    } else {
      setError(res.error)
    }
  }

  const items = overview?.items ?? []
  const counts = overview?.counts ?? { total: 0, joint: 0, active: 0, pwi: 0, excluded: 0, over2y: 0, near2y: 0 }
  const filteredItems = items.filter((item) => {
    if (filter === "joint") return item.category === "joint"
    if (filter === "active") return item.category === "active"
    if (filter === "pwi") return item.category === "pwi"
    if (filter === "deadline") return item.pwi2YearStatus === "over_2y" || item.pwi2YearStatus === "near_2y"
    return true
  })

  return (
    <section className="space-y-3 rounded-lg border bg-card p-4" aria-label="Work Items 관리" data-testid="work-items-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="flex items-center gap-1.5 text-left font-semibold"
            onClick={() => setOpen((prev) => !prev)}
            aria-expanded={open}
          >
            {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
            <span>Work Items 마스터 ({overview?.source.sheetName ?? (meeting.group || "WG 7")})</span>
          </button>
          <span className="rounded bg-muted px-2 py-0.5 text-xs font-medium">
            {counts.total}건
          </span>
          {counts.total > 0 ? (
            <>
              <span className="rounded bg-blue-50 px-2 py-0.5 text-xs text-blue-800">
                Joint {counts.joint} · Active {counts.active} · PWI {counts.pwi}
              </span>
              {counts.over2y > 0 ? (
                <span className="rounded bg-red-100 px-2 py-0.5 text-xs font-medium text-red-800">
                  2년 초과 {counts.over2y}건
                </span>
              ) : null}
              {counts.near2y > 0 ? (
                <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
                  차기 총회 전 도래 {counts.near2y}건
                </span>
              ) : null}
            </>
          ) : null}
          {overview?.source.syncedAt ? (
            <span className="text-xs text-muted-foreground">
              동기화: {formatLocalDateTime(overview.source.syncedAt)} (기준일 {overview.assessmentDate})
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={syncing}
            onClick={() => void handleSync()}
            data-testid="sync-work-items-btn"
          >
            <RefreshCw className={cn("mr-1.5 h-3.5 w-3.5", syncing && "animate-spin")} />
            {syncing ? "불러오는 중…" : "시트에서 불러오기"}
          </Button>
          {counts.total > 0 ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={agendaSyncing}
              onClick={() => void handleSyncAgenda()}
              data-testid="sync-work-items-agenda-btn"
            >
              <ListPlus className="mr-1.5 h-3.5 w-3.5" />
              {agendaSyncing ? "반영 중…" : "시간표 안건에 반영"}
            </Button>
          ) : null}
          {overview?.source.spreadsheetUrl ? (
            <a
              href={overview.source.spreadsheetUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-8 items-center rounded-md border px-2.5 text-xs font-medium hover:bg-muted"
            >
              구글 시트 열기
              <ExternalLink className="ml-1 h-3 w-3" />
            </a>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setConfigOpen((prev) => !prev)}
            aria-label="시트 연결 설정"
          >
            <Settings2 className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {configOpen ? (
        <div className="grid gap-3 rounded-md border bg-muted/30 p-3 md:grid-cols-[1fr_180px_auto]">
          <div className="space-y-1">
            <Label htmlFor="work-items-sheet-url" className="text-xs">
              Google Spreadsheet URL 또는 ID (단방향 읽기 전용)
            </Label>
            <Input
              id="work-items-sheet-url"
              value={spreadsheetUrl}
              onChange={(e) => setSpreadsheetUrl(e.target.value)}
              placeholder="https://docs.google.com/spreadsheets/d/..."
              className="h-8 text-xs"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="work-items-sheet-name" className="text-xs">
              시트(탭) 이름
            </Label>
            <Input
              id="work-items-sheet-name"
              value={sheetName}
              onChange={(e) => setSheetName(e.target.value)}
              placeholder="WG 7"
              className="h-8 text-xs"
            />
          </div>
          <div className="flex items-end">
            <Button type="button" size="sm" disabled={syncing} onClick={() => void handleSync()}>
              연결 및 동기화
            </Button>
          </div>
        </div>
      ) : null}

      {message ? <p role="status" className="text-xs text-green-700">{message}</p> : null}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}

      {open ? (
        counts.total === 0 ? (
          <div className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
            아직 동기화된 Work Item이 없습니다. 상단의 <strong>「시트에서 불러오기」</strong>를 누르면 Google Sheet에서 최신 WG 워크아이템을 가져와 어젠다·권고안·결의안·회의록 작성에 자동 연동합니다.
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Work Items 필터">
              {(
                [
                  ["all", `전체 (${counts.total})`],
                  ["joint", `Joint (${counts.joint})`],
                  ["active", `Active (${counts.active})`],
                  ["pwi", `PWI (${counts.pwi})`],
                  ["deadline", `2년 기한 관리 (${counts.over2y + counts.near2y})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={filter === key}
                  onClick={() => setFilter(key)}
                  className={cn(
                    "rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                    filter === key ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-muted/80",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="max-h-[460px] space-y-2 overflow-y-auto pr-1">
              {filteredItems.map((item) => {
                const draftNote = noteDrafts[item.id] ?? item.decisionNote
                const noteChanged = draftNote.trim() !== item.decisionNote.trim()
                return (
                  <div
                    key={item.id}
                    className={cn(
                      "space-y-2 rounded-md border p-3 text-xs",
                      item.category === "excluded" && "opacity-60",
                    )}
                    data-testid={`work-item-row-${item.projectId || item.rowOrder}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={cn(
                            "rounded px-1.5 py-0.5 font-semibold",
                            item.category === "joint" && "bg-purple-100 text-purple-800",
                            item.category === "active" && "bg-blue-100 text-blue-800",
                            item.category === "pwi" && "bg-emerald-100 text-emerald-800",
                            item.category === "excluded" && "bg-gray-200 text-gray-700",
                          )}
                        >
                          {CATEGORY_LABELS[item.category]}
                        </span>
                        <span className="font-bold text-sm">{item.reference}</span>
                        {item.acronym ? (
                          <span className="rounded bg-muted px-1.5 py-0.5 font-mono">{item.acronym}</span>
                        ) : null}
                        <span className="text-muted-foreground">Stage {item.stage}</span>
                        {item.timeframe && item.timeframe !== "-" ? (
                          <span className="text-muted-foreground">· {item.timeframe}</span>
                        ) : null}
                        {item.pwi2YearStatus === "over_2y" ? (
                          <span className="rounded bg-red-100 px-1.5 py-0.5 font-medium text-red-800">
                            2년 초과 ({item.twoYearDeadline})
                          </span>
                        ) : item.pwi2YearStatus === "near_2y" ? (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 font-medium text-amber-800">
                            2년 도래 예정 ({item.twoYearDeadline})
                          </span>
                        ) : item.twoYearDeadline && item.twoYearDeadline !== "-" ? (
                          <span className="text-muted-foreground">· 2Y {item.twoYearDeadline}</span>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-2">
                        {item.projectLink.startsWith("http") ? (
                          <a
                            href={item.projectLink}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center text-blue-700 underline"
                          >
                            Portal
                            <ExternalLink className="ml-0.5 h-3 w-3" />
                          </a>
                        ) : null}
                        {item.osdLink.startsWith("http") ? (
                          <a
                            href={item.osdLink}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center text-blue-700 underline"
                          >
                            OSD
                            <ExternalLink className="ml-0.5 h-3 w-3" />
                          </a>
                        ) : null}
                      </div>
                    </div>

                    <p className="text-foreground font-medium">{item.shortTitle}</p>

                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
                      <span>Leader: <strong className="text-foreground">{item.projectLeader || "-"}</strong></span>
                      <span>Latest N-Doc: <strong className="text-foreground">{item.latestDoc}</strong></span>
                      <span>Deliverable: <strong className="text-foreground">{item.deliverable}</strong></span>
                      {item.nextPlan ? (
                        <span>Next Plan: <strong className="text-foreground">{item.nextPlan}</strong></span>
                      ) : null}
                      {item.limitDate && item.limitDate !== "-" ? (
                        <span>Limit: <strong className="text-foreground">{item.limitDate}</strong></span>
                      ) : null}
                    </div>

                    <div className="grid gap-2 pt-1 md:grid-cols-[150px_170px_1fr_auto]">
                      <select
                        aria-label={`${item.reference} 안건 구분`}
                        value={item.categorySetting}
                        disabled={savingId === item.id}
                        onChange={(e) => void updateItem(item, { category: e.target.value as WorkItemCategory })}
                        className="h-8 rounded-md border bg-background px-2 text-xs"
                      >
                        <option value="auto">자동 분류 ({CATEGORY_LABELS[item.category]})</option>
                        <option value="joint">Joint</option>
                        <option value="active">Active</option>
                        <option value="pwi">PWI</option>
                        <option value="excluded">이번 회의 제외</option>
                      </select>

                      <select
                        aria-label={`${item.reference} 회의 상태`}
                        value={item.meetingStatus}
                        disabled={savingId === item.id}
                        onChange={(e) => void updateItem(item, { status: e.target.value as WorkItemMeetingStatus })}
                        className="h-8 rounded-md border bg-background px-2 text-xs"
                      >
                        {WORK_ITEM_MEETING_STATUSES.map((st) => (
                          <option key={st} value={st}>
                            상태: {WORK_ITEM_MEETING_STATUS_LABELS[st]}
                          </option>
                        ))}
                      </select>

                      <Input
                        aria-label={`${item.reference} 회의 결정사항 메모`}
                        value={draftNote}
                        onChange={(e) => setNoteDrafts((all) => ({ ...all, [item.id]: e.target.value }))}
                        onBlur={() => {
                          if (noteChanged) void updateItem(item, { decisionNote: draftNote })
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && noteChanged) {
                            e.preventDefault()
                            void updateItem(item, { decisionNote: draftNote })
                          }
                        }}
                        placeholder="회의 논의·결정 메모 (예: CD 승격 합의, PWI 1년 연장, 신규 N문서 반영 등 — Recommendations/Resolutions/Minutes에 자동 전달)"
                        className="h-8 text-xs"
                      />

                      {noteChanged ? (
                        <Button
                          type="button"
                          size="sm"
                          disabled={savingId === item.id}
                          onClick={() => void updateItem(item, { decisionNote: draftNote })}
                          className="h-8 text-xs"
                        >
                          저장
                        </Button>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )
      ) : null}
    </section>
  )
}
