"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import type React from "react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { isContribution } from "@/lib/meeting-workflow/agenda-items"
import type { Contribution } from "@/lib/meeting-workflow/contributions"
import { INPUT_EXTS, MAX_CONTRIBUTION_BYTES } from "@/lib/meeting-workflow/file-limits"
import { formatLocalDateTime } from "@/lib/meeting-workflow/format"
import type { EditorsSource, LiaisonSource } from "@/lib/meeting-workflow/liaison-reps"
import {
  CHECKLIST_STATUS_LABELS,
  computeResolutionChecklist,
  isLiaisonRelated,
  type ChecklistItem,
  type ChecklistStatus,
} from "@/lib/meeting-workflow/resolution-checklist"
import type { Meeting, MeetingDecisionKey } from "@/lib/meeting-workflow/schemas"
import type { MeetingWorkItemsOverview } from "@/lib/meeting-workflow/work-items"
import { cn } from "@/lib/utils"
import { ChevronDown, ChevronRight, Download, Trash2, Upload } from "lucide-react"
import { api } from "./api"

type Item = MeetingWorkItemsOverview["items"][number]
type RowState = "saving" | "saved" | "error"
type LegacyNote = { discussion: string; outputDocs: string }

const ACCEPT = INPUT_EXTS.map((ext) => `.${ext}`).join(",")

function checkFile(file: File): string | null {
  if (!(INPUT_EXTS as readonly string[]).includes(file.name.split(".").pop()?.toLowerCase() ?? "")) {
    return `${file.name}: 지원하지 않는 파일 형식입니다 (${INPUT_EXTS.join(", ")})`
  }
  if (file.size === 0) return `${file.name}: 빈 파일입니다.`
  if (file.size > MAX_CONTRIBUTION_BYTES) {
    return `${file.name}: ${(file.size / 1024 / 1024).toFixed(1)}MB — 파일당 최대 ${MAX_CONTRIBUTION_BYTES / 1024 / 1024}MB까지 올릴 수 있습니다.`
  }
  return null
}

/** 결과문서 드롭존: 끌어놓기 또는 클릭해서 결과문서 하나 선택. */
function DropZone({ label, disabled, onFile }: { label: string; disabled: boolean; onFile: (file: File) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const take = (files: FileList | null | undefined) => {
    const f = files?.[0]
    if (f && !disabled) onFile(f)
  }
  return (
    <div
      role="group"
      aria-label={label}
      onDragOver={(e: React.DragEvent) => {
        e.preventDefault()
        if (!disabled) setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e: React.DragEvent) => {
        e.preventDefault()
        setOver(false)
        take(e.dataTransfer.files)
      }}
      onClick={() => !disabled && input.current?.click()}
      className={cn(
        "flex min-h-[72px] cursor-pointer flex-col items-center justify-center gap-1 rounded-md border-2 border-dashed px-3 py-2 text-center text-xs text-muted-foreground transition-colors",
        disabled
          ? "opacity-60"
          : over
            ? "border-blue-500 bg-blue-50 dark:bg-blue-950/20"
            : "hover:border-blue-400 hover:bg-muted/30",
      )}
    >
      <Upload className="h-4 w-4" aria-hidden="true" />
      <span className="font-medium text-foreground">결과문서 업로드</span>
      <span>{over ? "여기에 놓으세요" : "끌어다 놓거나 클릭"}</span>
      <input
        ref={input}
        type="file"
        className="sr-only"
        accept={ACCEPT}
        aria-label={`${label} 파일 선택`}
        disabled={disabled}
        onChange={(e) => {
          const files = e.currentTarget.files
          take(files)
          e.currentTarget.value = ""
        }}
        onClick={(e) => e.stopPropagation()}
      />
    </div>
  )
}

/** PWI 결정 선택지 (연장·종료·NP 전환·TR 전환·유지) */
const PWI_CHOICES = [
  {
    key: "extend",
    label: "수명 연장",
    match: /수명\s*연장|차기.*총회까지.*연장|extension of the lifetime/i,
    template: () => "수명 연장 (차기 SC 6 총회까지 PWI 수명 연장)",
  },
  {
    key: "terminate",
    label: "종료",
    match: /PWI\s*종료|^종료|terminat/i,
    template: () => "PWI 종료 — 사유: ",
  },
  {
    key: "np",
    label: "NP 전환",
    match: /NP\s*전환|NP\s*투표|NWIP/i,
    template: (item: Item) =>
      `NP 전환 (NP 투표 회람) — Title: ${item.shortTitle} / Project Editor: ${item.projectEditor || item.projectLeader || "TBD"}`,
  },
  {
    key: "tr",
    label: "TR 전환",
    match: /TR\s*(?:로\s*)?전환|신규\s*TR|Development of a new Technical Report/i,
    template: (item: Item) =>
      `TR 전환 — Title: ${item.shortTitle} / Target dates: 36 months / Project Editor: ${item.projectEditor || item.projectLeader || "TBD"} / Scope: `,
  },
  {
    key: "keep",
    label: "유지 (Study Report 회람)",
    match: /^유지|Study Report 회람/i,
    template: () => "유지 — Study Report 회람 및 차기 회의 기고 요청",
  },
] as const

/** Active 프로젝트 단계 이행 빠른 입력 */
const STAGE_PHRASES = [
  "CD 등록·회람",
  "CD 생략 후 DIS 등록",
  "DIS 등록·투표",
  "FDIS 등록·투표",
  "FDIS 생략 후 발간",
  "목표일 연장:",
  "Title·Part 변경:",
  "리더·에디터 변경:",
  "WD 자체 진행(SC 결의 없음)",
] as const

const STATUS_BADGE_CLASSES: Record<ChecklistStatus, string> = {
  missing: "border-amber-300 bg-amber-100 text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200",
  filled: "border-emerald-300 bg-emerald-100 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200",
  auto: "border-blue-300 bg-blue-100 text-blue-900 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-200",
  none: "border-border bg-muted text-muted-foreground",
}

function SaveStatus({ state }: { state?: RowState }) {
  if (!state) return null
  return (
    <span className="text-xs text-muted-foreground" role="status">
      {state === "saving" ? (
        "저장 중…"
      ) : state === "saved" ? (
        "저장됨"
      ) : (
        <span className="text-red-600">저장 실패 — 다시 시도하세요</span>
      )}
    </span>
  )
}

/**
 * Meeting Minutes 탭 — 통합 "결의 체크리스트" (Resolution Checklist):
 * SC 6 결의 종류 순서대로 앱 데이터로 미리 채워 두고, 회의 중 확인·수정만 하게 한다.
 * (기존의 Work Item별 결정 + 기고서별 기록 + 기고서 외 결정을 하나로 통합)
 */
export function WorkItemDecisions({
  meetingId,
  meeting,
  disabled,
  onMeetingChange,
  hasWorkItems = true,
}: {
  meetingId: string
  meeting?: Meeting
  disabled: boolean
  onMeetingChange?: (meeting: Meeting) => void
  hasWorkItems?: boolean
}) {
  const [items, setItems] = useState<Item[] | null>(null)
  const [editors, setEditors] = useState<EditorsSource>({ sheetName: "Project Editors", syncedAt: null, error: "", editors: [] })
  const [liaison, setLiaison] = useState<LiaisonSource>({ sheetName: "Liaison Reps", syncedAt: null, error: "", reps: [] })
  const [inputs, setInputs] = useState<Contribution[]>([])
  const [outputs, setOutputs] = useState<Contribution[]>([])
  const [serverByWorkItem, setServerByWorkItem] = useState<Record<string, string[]>>({})
  const [localWi, setLocalWi] = useState<Record<string, string>>({})
  const [wiState, setWiState] = useState<Record<string, RowState>>({})
  const [otherNotes, setOtherNotes] = useState<Record<string, string>>({})
  const [otherState, setOtherState] = useState<Record<string, RowState>>({})
  const [localDecision, setLocalDecision] = useState<Partial<Record<MeetingDecisionKey, string>>>({})
  const [decisionState, setDecisionState] = useState<Partial<Record<MeetingDecisionKey, RowState>>>({})
  const [legacyLocal, setLegacyLocal] = useState<Record<string, LegacyNote>>({})
  const [legacyState, setLegacyState] = useState<Record<string, RowState>>({})
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [showEditorsTable, setShowEditorsTable] = useState(false)
  const [showLiaisonTable, setShowLiaisonTable] = useState(false)
  const [showNoInputWiUploads, setShowNoInputWiUploads] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState("")
  const [error, setError] = useState("")
  const [errorAt, setErrorAt] = useState<{ key: string; text: string } | null>(null)
  const [otherTitle, setOtherTitle] = useState("")
  const [startNo, setStartNo] = useState<string | null>(null)
  const startValue = startNo ?? meeting?.outputStartNo ?? ""

  const load = useCallback(async () => {
    const [wi, c] = await Promise.all([
      api<{ overview: MeetingWorkItemsOverview }>(`/api/meetings/${meetingId}/work-items`),
      api<{
        contributions: Contribution[]
        inputs?: Contribution[]
        outputs?: Contribution[]
        outputNumbersByWorkItem?: Record<string, string[]>
      }>(`/api/meetings/${meetingId}/contributions?kind=output`),
    ])
    if (wi.ok) {
      setItems(hasWorkItems ? wi.body.overview.items.filter((i) => i.category !== "excluded") : [])
      if (wi.body.overview.editors) setEditors(wi.body.overview.editors)
      if (wi.body.overview.liaison) setLiaison(wi.body.overview.liaison)
    } else if (hasWorkItems) {
      setError(wi.error)
    } else {
      setItems([])
    }
    if (c.ok) {
      setInputs(c.body.inputs ?? [])
      setOutputs(c.body.outputs ?? c.body.contributions ?? [])
      setServerByWorkItem(c.body.outputNumbersByWorkItem ?? {})
    } else {
      setError(c.error)
    }
  }, [meetingId, hasWorkItems])

  useEffect(() => {
    const t = setTimeout(() => void load(), 0)
    return () => clearTimeout(t)
  }, [load])

  const wiValue = (item: Item) => localWi[item.id] ?? item.decisionNote
  const otherNoteValue = (c: Contribution) => otherNotes[c.id] ?? c.decisionNote ?? ""
  const savedDecision = (key: MeetingDecisionKey) => meeting?.meetingDecisions?.[key] ?? ""
  const decisionValue = (key: MeetingDecisionKey) => localDecision[key] ?? savedDecision(key)

  async function saveWorkItem(item: Item, overrideText?: string) {
    const next = overrideText !== undefined ? overrideText : localWi[item.id]
    if (next === undefined || next === item.decisionNote) return
    setWiState((s) => ({ ...s, [item.id]: "saving" }))
    const res = await api<{ overview: MeetingWorkItemsOverview }>(`/api/meetings/${meetingId}/work-items`, {
      method: "PUT",
      json: { workItemId: item.id, decisionNote: next },
    })
    if (!res.ok) {
      console.error("[v0] 결정 메모 저장 실패:", res.error)
      setWiState((s) => ({ ...s, [item.id]: "error" }))
      return
    }
    setItems(res.body.overview.items.filter((i) => i.category !== "excluded"))
    setLocalWi((all) => {
      const { [item.id]: _done, ...rest } = all
      return rest
    })
    setWiState((s) => ({ ...s, [item.id]: "saved" }))
  }

  async function saveOtherNote(c: Contribution, overrideText?: string) {
    const next = overrideText !== undefined ? overrideText : otherNotes[c.id]
    if (next === undefined || next === (c.decisionNote ?? "")) return
    setOtherState((s) => ({ ...s, [c.id]: "saving" }))
    const res = await api<{ contribution: Contribution; inputs?: Contribution[]; outputs?: Contribution[] }>(
      `/api/meetings/${meetingId}/contributions/${c.id}`,
      {
        method: "PUT",
        json: { decisionNote: next },
      },
    )
    if (!res.ok) {
      console.error("[v0] 그 밖의 문서 논의 메모 저장 실패:", res.error)
      setOtherState((s) => ({ ...s, [c.id]: "error" }))
      return
    }
    if (res.body.inputs) setInputs(res.body.inputs)
    if (res.body.outputs) setOutputs(res.body.outputs)
    setOtherNotes((all) => {
      const { [c.id]: _done, ...rest } = all
      return rest
    })
    setOtherState((s) => ({ ...s, [c.id]: "saved" }))
  }

  async function saveDecisionField(key: MeetingDecisionKey, overrideValue?: string) {
    if (!meeting) return
    const next = overrideValue !== undefined ? overrideValue : localDecision[key]
    if (next === undefined || next === savedDecision(key)) return
    setDecisionState((s) => ({ ...s, [key]: "saving" }))
    const res = await api<{ meeting: Meeting }>(`/api/meetings/${meetingId}/decisions`, {
      method: "PUT",
      json: { key, value: next },
    })
    if (!res.ok) {
      console.error("[v0] 결정 저장 실패:", res.error)
      setDecisionState((s) => ({ ...s, [key]: "error" }))
      return
    }
    onMeetingChange?.(res.body.meeting)
    setLocalDecision((all) => {
      const { [key]: _done, ...rest } = all
      return rest
    })
    setDecisionState((s) => ({ ...s, [key]: "saved" }))
  }

  async function saveLegacyAgendaNote(itemId: string) {
    if (!meeting) return
    const next = legacyLocal[itemId]
    if (!next) return
    const orig = meeting.agendaItems.find((a) => a.id === itemId)
    if (next.discussion === (orig?.discussion ?? "") && next.outputDocs === (orig?.outputDocs ?? "")) return
    setLegacyState((s) => ({ ...s, [itemId]: "saving" }))
    const res = await api<{ meeting: Meeting }>(`/api/meetings/${meetingId}/agenda-notes`, {
      method: "PUT",
      json: { itemId, ...next },
    })
    if (!res.ok) {
      console.error("[v0] 기존 논의 기록 저장 실패:", res.error)
      setLegacyState((s) => ({ ...s, [itemId]: "error" }))
      return
    }
    onMeetingChange?.(res.body.meeting)
    setLegacyLocal((all) => {
      const { [itemId]: _done, ...rest } = all
      return rest
    })
    setLegacyState((s) => ({ ...s, [itemId]: "saved" }))
  }

  function applyPwiChoice(item: Item, choice: (typeof PWI_CHOICES)[number]) {
    const next = choice.template(item)
    setLocalWi((all) => ({ ...all, [item.id]: next }))
    void saveWorkItem(item, next)
  }

  function addStagePhrase(item: Item, phrase: string) {
    const cur = wiValue(item).trimEnd()
    const next = cur ? `${cur}${/[.;:]$/.test(cur) ? "" : ";"} ${phrase} ` : `${phrase} `
    setLocalWi((all) => ({ ...all, [item.id]: next }))
    if (!phrase.endsWith(":")) {
      void saveWorkItem(item, next.trim())
    }
  }

  function applyOtherTemplate(c: Contribution, text: string) {
    setOtherNotes((all) => ({ ...all, [c.id]: text }))
    void saveOtherNote(c, text)
  }

  function appendDecisionLine(key: MeetingDecisionKey, line: string) {
    const cur = decisionValue(key).trim()
    const next = cur ? `${cur}\n${line}` : line
    setLocalDecision((all) => ({ ...all, [key]: next }))
    void saveDecisionField(key, next)
  }

  async function saveStartNo() {
    if (!meeting || startNo === null || startNo.trim() === (meeting.outputStartNo ?? "")) return
    const normalized = startNo.trim().toUpperCase().replace(/^N?\s*/, (m) => (m ? "N" : ""))
    const res = await api<{ meeting: Meeting }>(`/api/meetings/${meetingId}`, {
      method: "PUT",
      json: { meeting: { outputStartNo: normalized }, version: meeting.version },
    })
    if (!res.ok) {
      setErrorAt({ key: "start", text: res.error })
      return
    }
    setErrorAt(null)
    setStartNo(null)
    onMeetingChange?.(res.body.meeting)
    await load()
  }

  async function setLocked(locked: boolean) {
    if (!locked && !confirm("결과문서 번호 고정을 풀까요?\n번호가 다시 화면 순서대로 매겨져 이미 알린 번호가 바뀔 수 있습니다.")) return
    setBusy(true)
    try {
      const res = await api<{ meeting: Meeting }>(`/api/meetings/${meetingId}/contributions/lock`, {
        json: { locked, kind: "output" },
      })
      if (!res.ok) {
        setErrorAt({ key: "start", text: res.error })
        return
      }
      setErrorAt(null)
      onMeetingChange?.(res.body.meeting)
      setMessage(
        locked
          ? "결과문서 번호를 고정했습니다. 이후 등록하는 결과문서는 마지막 번호 다음 번호를 받습니다."
          : "결과문서 번호 고정을 풀었습니다.",
      )
      await load()
    } finally {
      setBusy(false)
    }
  }

  async function uploadOutput(file: File, meta: Record<string, string>, key: string) {
    const problem = checkFile(file)
    if (problem) {
      setErrorAt({ key, text: problem })
      return false
    }
    setErrorAt(null)
    setBusy(true)
    try {
      const form = new FormData()
      form.append("file", file)
      form.append("kind", "output")
      for (const [k, v] of Object.entries(meta)) form.append(k, v)
      const res = await api<{ contribution: Contribution }>(`/api/meetings/${meetingId}/contributions`, { form })
      if (!res.ok) {
        setErrorAt({ key, text: res.error })
        return false
      }
      setMessage(`결과문서 ${file.name}을(를) 등록했습니다.`)
      await load()
      return true
    } finally {
      setBusy(false)
    }
  }

  async function uploadOtherOutput(file: File) {
    const title = otherTitle.trim() || file.name
    if (await uploadOutput(file, { title }, "other")) {
      setOtherTitle("")
    }
  }

  async function removeOutput(c: Contribution) {
    if (!confirm(`${c.title || c.fileName}\n\n이 결과문서를 삭제할까요?`)) return
    setBusy(true)
    try {
      const res = await api(`/api/meetings/${meetingId}/contributions/${c.id}`, { method: "DELETE" })
      if (!res.ok) {
        setMessage(res.error)
        return
      }
      await load()
    } finally {
      setBusy(false)
    }
  }

  async function setOutputNumberExcluded(item: Item, excluded: boolean) {
    setBusy(true)
    setErrorAt(null)
    setItems((current) => current?.map((entry) => entry.id === item.id ? { ...entry, outputNumberExcluded: excluded } : entry) ?? null)
    try {
      const res = await api(`/api/meetings/${meetingId}/work-items`, {
        method: "PUT",
        json: { workItemId: item.id, outputNumberExcluded: excluded },
      })
      if (!res.ok) {
        setItems((current) => current?.map((entry) => entry.id === item.id ? { ...entry, outputNumberExcluded: item.outputNumberExcluded } : entry) ?? null)
        setErrorAt({ key: item.id, text: res.error })
        return
      }
      await load()
    } finally {
      setBusy(false)
    }
  }

  const activeItems = items ?? []
  const pwis = activeItems.filter((i) => i.category === "pwi")
  const projects = activeItems.filter((i) => i.category !== "pwi")
  const inputsByItem = (id: string) => inputs.filter((c) => c.workItemId === id)
  const outputsByItem = (id: string) => outputs.filter((c) => c.workItemId === id)
  const otherInputs = inputs.filter((c) => !c.workItemId)
  const otherOutputs = outputs.filter((c) => !c.workItemId)
  const locked = !!meeting?.outputNumbersLocked
  const parsedStartMatch = startValue.match(/(\d+)/)
  const parsedStart = parsedStartMatch ? Number(parsedStartMatch[1]) : null
  const effectiveByWorkItem: Record<string, string[]> = (() => {
    if (locked || parsedStart === null) return serverByWorkItem
    const map: Record<string, string[]> = {}
    let cursor = parsedStart
    for (const item of activeItems) {
      if (item.outputNumberExcluded) continue
      const iOutputs = outputsByItem(item.id)
      const iInputs = inputsByItem(item.id)
      if (iOutputs.length > 0) {
        map[item.id] = iOutputs.map(() => `N${cursor++}`)
      } else if (iInputs.length > 0) {
        map[item.id] = [`N${cursor++}`]
      }
    }
    return map
  })()

  // Live merged state for real-time checklist status computation
  const liveMeeting: Pick<Meeting, "group" | "groupType" | "meetingDecisions" | "agendaItems"> = {
    group: meeting?.group ?? "WG 7",
    groupType: hasWorkItems ? "WG" : (meeting?.groupType || "AG"),
    meetingDecisions: { ...(meeting?.meetingDecisions ?? {}), ...localDecision },
    agendaItems: meeting?.agendaItems ?? [],
  }
  const liveItems = activeItems.map((i) => (localWi[i.id] !== undefined ? { ...i, decisionNote: localWi[i.id] } : i))
  const liveInputs = inputs.map((c) => (otherNotes[c.id] !== undefined ? { ...c, decisionNote: otherNotes[c.id] } : c))
  const checklist = computeResolutionChecklist({
    meeting: liveMeeting,
    items: liveItems,
    inputs: liveInputs,
    outputs,
    outputNumbersByWorkItem: effectiveByWorkItem,
    editors,
    liaison,
  })
  const checklistByKey = Object.fromEntries(checklist.map((c) => [c.key, c])) as Record<string, ChecklistItem | undefined>
  const counts = {
    missing: checklist.filter((c) => c.status === "missing").length,
    filled: checklist.filter((c) => c.status === "filled").length,
    auto: checklist.filter((c) => c.status === "auto").length,
    none: checklist.filter((c) => c.status === "none").length,
  }

  const canDownloadOutputs = outputs.length > 0 && outputs.every((c) => c.number || c.outputNumberExcluded)
  const allocatedNums = [
    ...Object.values(effectiveByWorkItem).flat(),
    ...otherOutputs.map((c) => c.number).filter((x): x is string => Boolean(x)),
  ].map((s) => Number(s.slice(1)))
  const isDisabled = disabled || busy
  const errorFor = (key: string) =>
    errorAt?.key === key ? <p role="alert" className="text-xs text-red-600">{errorAt.text}</p> : null
  const outputBadge = (c: Contribution) => (
    <span className="w-16 shrink-0 text-sm font-bold tabular-nums text-emerald-700 dark:text-emerald-300">
      {c.number ?? "—"}
    </span>
  )
  const fileLink = (c: Contribution) => (
    <a href={`/api/meetings/${meetingId}/inputs/${c.inputId}/download`} className="min-w-0 break-all underline">
      {c.fileName}
    </a>
  )
  const delBtn = (c: Contribution) => (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="h-7 w-7 shrink-0 text-muted-foreground hover:text-red-600"
      aria-label={`${c.fileName} 삭제`}
      disabled={isDisabled}
      onClick={() => void removeOutput(c)}
    >
      <Trash2 className="h-4 w-4" aria-hidden="true" />
    </Button>
  )

  const wiLabel = (i: Item) => `${i.shortId}${i.acronym ? ` (${i.acronym})` : ""}`
  const outputNumberCheckbox = (item: Item) => (
    <label className="inline-flex shrink-0 items-center gap-2 text-xs">
      <input
        type="checkbox"
        aria-label={`${item.shortId} 산출문서 번호 제외`}
        checked={item.outputNumberExcluded}
        disabled={isDisabled || locked}
        onChange={(event) => void setOutputNumberExcluded(item, event.currentTarget.checked)}
      />
      번호 제외
    </label>
  )
  const itemsWithOutputActivity = activeItems.filter(
    (i) => i.outputNumberExcluded || inputsByItem(i.id).length > 0 || outputsByItem(i.id).length > 0 || (effectiveByWorkItem[i.id]?.length ?? 0) > 0,
  )
  const itemsWithoutOutputActivity = activeItems.filter((i) => !itemsWithOutputActivity.some((a) => a.id === i.id))
  const noInputPwis = pwis.filter((i) => inputsByItem(i.id).length === 0)
  const liaisonCandidates = [
    ...otherInputs.filter((c) => isLiaisonRelated(`${c.title} ${c.fileName} ${otherNoteValue(c)}`)),
    ...otherOutputs.filter((c) => isLiaisonRelated(`${c.title} ${c.fileName}`)),
  ]
  const legacyRecordedAgendaItems = (meeting?.agendaItems ?? []).filter(
    (a) => isContribution(a.number) && ((a.discussion ?? "").trim() || (a.outputDocs ?? "").trim()),
  )

  function toggleSection(key: string) {
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }))
  }
  function jumpToSection(item: ChecklistItem) {
    setCollapsed((prev) => ({ ...prev, [item.key]: false }))
    const el = document.getElementById(item.anchor)
    el?.scrollIntoView({ behavior: "smooth", block: "start" })
  }
  const allCollapsed = checklist.length > 0 && checklist.every((c) => collapsed[c.key])
  function toggleAllSections() {
    const next = !allCollapsed
    setCollapsed(Object.fromEntries(checklist.map((c) => [c.key, next])))
  }

  function renderSectionHeader(key: string, fallbackTitle: string) {
    const meta = checklistByKey[key]
    const isCollapsed = !!collapsed[key]
    const status = meta?.status ?? "none"
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/20 px-4 py-3">
        <button
          type="button"
          onClick={() => toggleSection(key)}
          aria-expanded={!isCollapsed}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {isCollapsed ? (
            <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          )}
          <span className="font-semibold">
            {meta ? `${meta.step}. ${meta.label}` : fallbackTitle}
          </span>
          <Badge variant="outline" className={cn("shrink-0 text-xs", STATUS_BADGE_CLASSES[status])}>
            {CHECKLIST_STATUS_LABELS[status]}
          </Badge>
          {meta?.summary ? (
            <span className="min-w-0 truncate text-xs text-muted-foreground">· {meta.summary}</span>
          ) : null}
        </button>
      </div>
    )
  }

  return (
    <div className="space-y-4" data-testid="work-item-decisions">
      {/* 상단 결의 체크리스트 현황 요약 바 */}
      <section
        className="space-y-3 rounded-lg border bg-muted/15 p-4"
        aria-label="결의 체크리스트 요약"
        data-testid="resolution-checklist-summary"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="font-semibold">결의 체크리스트 (Resolution Checklist)</h3>
            <p className="text-xs text-muted-foreground">
              SC 6 결의 종류 순서대로 앱 데이터로 미리 채워 두었습니다. 회의 중 각 칸을 확인·선택하면 자동 저장되며, Recommendations·Resolutions·Minutes에 그대로 반영됩니다.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <Badge variant="outline" className={STATUS_BADGE_CLASSES.missing}>
              결정 필요 {counts.missing}
            </Badge>
            <Badge variant="outline" className={STATUS_BADGE_CLASSES.filled}>
              입력됨 {counts.filled}
            </Badge>
            <Badge variant="outline" className={STATUS_BADGE_CLASSES.auto}>
              자동 준비됨 {counts.auto}
            </Badge>
            <Badge variant="outline" className={STATUS_BADGE_CLASSES.none}>
              해당 없음 {counts.none}
            </Badge>
            <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={toggleAllSections}>
              {allCollapsed ? "모두 펼치기" : "모두 접기"}
            </Button>
          </div>
        </div>
        <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
          {checklist.map((c) => (
            <button
              key={c.key}
              type="button"
              onClick={() => jumpToSection(c)}
              className={cn(
                "flex items-center justify-between gap-2 rounded border px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-muted/50",
                c.status === "missing"
                  ? "border-amber-300 bg-amber-50/40 dark:border-amber-900 dark:bg-amber-950/20"
                  : c.status === "filled"
                    ? "border-emerald-300 bg-emerald-50/30 dark:border-emerald-900 dark:bg-emerald-950/15"
                    : "bg-background",
              )}
            >
              <span className="min-w-0 truncate font-medium">
                {c.step}. {c.label}
              </span>
              <span
                className={cn(
                  "shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium",
                  STATUS_BADGE_CLASSES[c.status],
                )}
              >
                {CHECKLIST_STATUS_LABELS[c.status]}
              </span>
            </button>
          ))}
        </div>
      </section>

      {message ? <p role="status" className="text-sm text-green-700">{message}</p> : null}
      {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}

      {/* 1. Interim Meeting (WG 전용) */}
      {hasWorkItems ? (
        <section
          id="checklist-nextInterim"
          className="overflow-hidden rounded-lg border"
          aria-label="Interim Meeting"
        >
          {renderSectionHeader("nextInterim", "Interim Meeting")}
          {!collapsed.nextInterim ? (
            <div className="space-y-3 p-4">
              <div className="rounded bg-muted/40 p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-foreground">
                    미리 채워진 다룰 주제 (진행 중 프로젝트·PWI {activeItems.length}건)
                  </span>
                  {activeItems.length > 0 ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-6 px-2 text-xs"
                      disabled={isDisabled}
                      onClick={() => {
                        const topics = `Topics: ${activeItems.map(wiLabel).join(", ")}, New work item proposals, Collaboration with relevant groups, Other issues`
                        const cur = decisionValue("nextInterim").trim()
                        const next = cur
                          ? cur.includes("Topics:")
                            ? cur
                            : `${cur}\n${topics}`
                          : `Venue: TBD (hybrid)\nDate: YYYY-MM-DD\n${topics}`
                        setLocalDecision((all) => ({ ...all, nextInterim: next }))
                        void saveDecisionField("nextInterim", next)
                      }}
                    >
                      주제 목록 입력 칸에 채우기
                    </Button>
                  ) : null}
                </div>
                <p className="mt-1 text-muted-foreground">
                  {activeItems.length > 0
                    ? `${activeItems.map(wiLabel).join(", ")} · New work item proposals · Collaboration with relevant groups · Other issues`
                    : "동기화된 Work Item이 없습니다. 회의 정보 → Work Items에서 시트를 불러오세요."}
                </p>
              </div>
              <div className="space-y-1">
                <div className="flex items-baseline justify-between gap-2">
                  <Label htmlFor="decision-nextInterim" className="text-sm">
                    차기 WG Interim Meeting 장소·날짜·주제 확인
                  </Label>
                  <SaveStatus state={decisionState.nextInterim} />
                </div>
                <Textarea
                  id="decision-nextInterim"
                  rows={3}
                  maxLength={4000}
                  placeholder="예: Venue: Seongnam, Korea (Hybrid) / Date: 2027-07-27 ~ 2027-07-30 / Topics: 진행 중 프로젝트·PWI 전체, 신규 제안 등"
                  value={decisionValue("nextInterim")}
                  disabled={isDisabled}
                  onChange={(e) => setLocalDecision((all) => ({ ...all, nextInterim: e.target.value }))}
                  onBlur={() => void saveDecisionField("nextInterim")}
                />
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* 2. PWI 수명 연장 / 종료 (WG 전용) */}
      {hasWorkItems ? (
        <section
          id="checklist-pwiLifetime"
          className="overflow-hidden rounded-lg border"
          aria-label="PWI 수명 연장 / 종료"
        >
          {renderSectionHeader("pwiLifetime", "PWI 수명 연장 / 종료")}
          {!collapsed.pwiLifetime ? (
            <div className="space-y-3 p-4">
              <p className="text-xs text-muted-foreground">
                모든 PWI와 2년 기한입니다. 각 PWI마다 <strong>수명 연장 · 종료 · NP 전환 · TR 전환 · 유지</strong> 중 하나를 선택하고 필요한 세부 사항(사유, Scope, 에디터 등)을 적으세요.
              </p>
              {items === null ? <p className="text-sm text-muted-foreground">불러오는 중…</p> : null}
              {items !== null && pwis.length === 0 ? (
                <p className="text-sm text-muted-foreground">진행 중인 PWI가 없습니다.</p>
              ) : null}
              <ul className="space-y-3">
                {pwis.map((item) => {
                  const st = wiState[item.id]
                  const itemInputs = inputsByItem(item.id)
                  const assignedNumbers = effectiveByWorkItem[item.id] ?? []
                  const curVal = wiValue(item)
                  const hasDecision = Boolean(curVal.trim())
                  const isUrgent = item.pwi2YearStatus === "over_2y" || item.pwi2YearStatus === "near_2y"
                  return (
                    <li
                      key={item.id}
                      id={`wi-${item.id}`}
                      className={cn(
                        "space-y-2 rounded-md border p-3",
                        hasDecision
                          ? "border-emerald-300 bg-emerald-50/20 dark:border-emerald-900 dark:bg-emerald-950/10"
                          : isUrgent
                            ? "border-amber-300 bg-amber-50/30 dark:border-amber-900 dark:bg-amber-950/15"
                            : "",
                      )}
                    >
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="font-semibold">{item.shortId}</span>
                        <span className="min-w-0 flex-1 break-words">
                          {item.shortTitle}
                          {item.acronym ? ` (${item.acronym})` : ""}
                        </span>
                        {item.pwi2YearStatus === "over_2y" ? (
                          <Badge variant="destructive" className="text-xs">
                            2년 초과 ({item.twoYearDeadline})
                          </Badge>
                        ) : item.pwi2YearStatus === "near_2y" ? (
                          <Badge variant="outline" className="border-amber-400 bg-amber-100 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-200">
                            차기 총회 전 2년 도래 ({item.twoYearDeadline})
                          </Badge>
                        ) : item.twoYearDeadline && item.twoYearDeadline !== "-" ? (
                          <span className="text-xs text-muted-foreground">2년 기한: {item.twoYearDeadline}</span>
                        ) : null}
                        {assignedNumbers.length > 0 ? (
                          <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-xs font-semibold tabular-nums text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
                            산출물 {assignedNumbers.join(", ")}
                          </span>
                        ) : null}
                        <SaveStatus state={st} />
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        {item.projectEditor || item.projectLeader ? (
                          <span>에디터/리더: {item.projectEditor || item.projectLeader}</span>
                        ) : null}
                        {itemInputs.length > 0 ? (
                          <span>
                            이번 회의 기고서:{" "}
                            {itemInputs.map((c) => `${c.number ?? "—"} (${c.title || c.fileName})`).join(", ")}
                          </span>
                        ) : (
                          <span>이번 회의 기고서 없음 (Latest: {item.latestDoc})</span>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {PWI_CHOICES.map((choice) => {
                          const active = choice.match.test(curVal)
                          return (
                            <Button
                              key={choice.key}
                              type="button"
                              size="sm"
                              variant={active ? "default" : "outline"}
                              className="h-7 px-2.5 text-xs"
                              disabled={isDisabled}
                              onClick={() => applyPwiChoice(item, choice)}
                            >
                              {choice.label}
                            </Button>
                          )
                        })}
                      </div>
                      <Textarea
                        aria-label={`${item.shortId} 결정 메모`}
                        rows={2}
                        maxLength={4000}
                        placeholder="위 버튼으로 결정 종류를 고른 뒤 세부 내용(종료 사유, 전환 시 Title·Scope·에디터 등)을 확인·수정하세요"
                        value={curVal}
                        disabled={isDisabled}
                        onChange={(e) => setLocalWi((all) => ({ ...all, [item.id]: e.target.value }))}
                        onBlur={() => void saveWorkItem(item)}
                      />
                    </li>
                  )
                })}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* 3. 단계 이행 (CD/DIS/FDIS 등) (WG 전용) */}
      {hasWorkItems ? (
        <section
          id="checklist-stage"
          className="overflow-hidden rounded-lg border"
          aria-label="단계 이행 (CD/DIS/FDIS 등)"
        >
          {renderSectionHeader("stage", "단계 이행 (CD/DIS/FDIS 등)")}
          {!collapsed.stage ? (
            <div className="space-y-3 p-4">
              <p className="text-xs text-muted-foreground">
                Active·Joint 프로젝트 목록입니다. 단계 이행(CD/DIS/FDIS), 일정 변경, 제목·파트 변경 등 결정 사항을 선택·입력하세요.
              </p>
              {items !== null && projects.length === 0 ? (
                <p className="text-sm text-muted-foreground">Active 프로젝트가 없습니다.</p>
              ) : null}
              <ul className="space-y-3">
                {projects.map((item) => {
                  const st = wiState[item.id]
                  const itemInputs = inputsByItem(item.id)
                  const assignedNumbers = effectiveByWorkItem[item.id] ?? []
                  const curVal = wiValue(item)
                  return (
                    <li
                      key={item.id}
                      id={`wi-${item.id}`}
                      className={cn(
                        "space-y-2 rounded-md border p-3",
                        curVal.trim()
                          ? "border-emerald-300 bg-emerald-50/20 dark:border-emerald-900 dark:bg-emerald-950/10"
                          : "",
                      )}
                    >
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="font-semibold">{item.shortId}</span>
                        <span className="min-w-0 flex-1 break-words">
                          {item.shortTitle}
                          {item.acronym ? ` (${item.acronym})` : ""}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          Stage {item.stage}
                          {item.targetDate && item.targetDate !== "-" ? ` · 목표일 ${item.targetDate}` : ""}
                        </span>
                        {assignedNumbers.length > 0 ? (
                          <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-xs font-semibold tabular-nums text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
                            산출물 {assignedNumbers.join(", ")}
                          </span>
                        ) : null}
                        <SaveStatus state={st} />
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        {item.projectEditor || item.projectLeader ? (
                          <span>에디터/리더: {item.projectEditor || item.projectLeader}</span>
                        ) : null}
                        {itemInputs.length > 0 ? (
                          <span>
                            이번 회의 기고서:{" "}
                            {itemInputs.map((c) => `${c.number ?? "—"} (${c.title || c.fileName})`).join(", ")}
                          </span>
                        ) : (
                          <span>이번 회의 기고서 없음</span>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {STAGE_PHRASES.map((p) => (
                          <Button
                            key={p}
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-6 px-2 text-xs"
                            disabled={isDisabled}
                            onClick={() => addStagePhrase(item, p)}
                          >
                            {p}
                          </Button>
                        ))}
                      </div>
                      <Textarea
                        aria-label={`${item.shortId} 결정 메모`}
                        rows={2}
                        maxLength={4000}
                        placeholder="예: DIS 등록, DIS 투표 후 2027-06 FDIS 목표 / 목표일 2027-11로 12개월 연장"
                        value={curVal}
                        disabled={isDisabled}
                        onChange={(e) => setLocalWi((all) => ({ ...all, [item.id]: e.target.value }))}
                        onBlur={() => void saveWorkItem(item)}
                      />
                    </li>
                  )
                })}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* 4. 신규 PWI / TR (및 그 밖의 기고서 결정) */}
      <section
        id="checklist-newWork"
        className="overflow-hidden rounded-lg border"
        aria-label="신규 PWI / TR"
      >
        {renderSectionHeader("newWork", hasWorkItems ? "신규 PWI / TR (그 밖의 기고서)" : "기고서별 검토·결정")}
        {!collapsed.newWork ? (
          <div className="space-y-3 p-4">
            <p className="text-xs text-muted-foreground">
              {hasWorkItems
                ? "Input Contribution 탭의 '그 밖의 문서'(신규 제안, 리에종, 일반 기고서 등)입니다. 신규 PWI·TR 승인 시 버튼을 눌러 Title·Scope·에디터를 기록하세요."
                : "접수된 기고서별 검토 결과와 합의 사항을 기록하세요."}
            </p>
            {otherInputs.length > 0 ? (
              <ul className="space-y-3">
                {otherInputs.map((c) => {
                  const st = otherState[c.id]
                  const noteVal = otherNoteValue(c)
                  return (
                    <li
                      key={c.id}
                      className={cn(
                        "space-y-2 rounded-md border p-3",
                        noteVal.trim()
                          ? "border-emerald-300 bg-emerald-50/20 dark:border-emerald-900 dark:bg-emerald-950/10"
                          : "border-amber-300 bg-amber-50/20 dark:border-amber-900 dark:bg-amber-950/10",
                      )}
                    >
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="w-14 shrink-0 font-bold tabular-nums text-blue-700 dark:text-blue-300">
                          {c.number ?? "—"}
                        </span>
                        <span className="font-semibold">{c.title || c.fileName}</span>
                        {c.submitterName || c.submitterEmail ? (
                          <span className="text-xs text-muted-foreground">
                            ({[c.submitterName, c.submitterEmail].filter(Boolean).join(" · ")})
                          </span>
                        ) : null}
                        <span className="ml-auto flex items-center gap-2 text-xs">
                          {fileLink(c)}
                          <SaveStatus state={st} />
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-6 px-2 text-xs"
                          disabled={isDisabled}
                          onClick={() =>
                            applyOtherTemplate(
                              c,
                              `신규 PWI 승인 (It was agreed to initiate a new PWI) — Title: ${c.title || ""} / Scope: / Project editors: ${c.submitterName || ""}`,
                            )
                          }
                        >
                          신규 PWI 승인
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-6 px-2 text-xs"
                          disabled={isDisabled}
                          onClick={() =>
                            applyOtherTemplate(
                              c,
                              `신규 TR 승인 (Development of a new Technical Report) — Title: ${c.title || ""} / Target dates: 36 months / SDGs: / Scope: / Project editors: ${c.submitterName || ""}`,
                            )
                          }
                        >
                          신규 TR 승인
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-6 px-2 text-xs"
                          disabled={isDisabled}
                          onClick={() =>
                            applyOtherTemplate(
                              c,
                              "리에종 문서 검토 완료 — 회신·발송 문서는 10번(리에종 문서 발송) 참조",
                            )
                          }
                        >
                          리에종 검토·회신
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-6 px-2 text-xs"
                          disabled={isDisabled}
                          onClick={() =>
                            applyOtherTemplate(c, "검토 완료 — 차기 회의에 수정 기고 요청 (이번 회의 SC 결의 없음)")
                          }
                        >
                          차기 재논의 (결의 없음)
                        </Button>
                      </div>
                      <Textarea
                        aria-label={`${c.number ?? c.title ?? c.fileName} 논의 메모`}
                        rows={2}
                        maxLength={4000}
                        placeholder="승인 여부, 신규 PWI/TR의 Title·Scope·에디터 또는 검토 결과를 적으세요 (칸을 벗어나면 자동 저장)"
                        value={noteVal}
                        disabled={isDisabled}
                        onChange={(e) => setOtherNotes((all) => ({ ...all, [c.id]: e.target.value }))}
                        onBlur={() => void saveOtherNote(c)}
                      />
                    </li>
                  )
                })}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">
                Input Contribution 탭에 등록된 그 밖의 문서가 없습니다.
              </p>
            )}

            {/* 기존에 agendaItems.discussion / outputDocs 에 입력해 둔 기록이 있으면 보존·편집 */}
            {legacyRecordedAgendaItems.length > 0 ? (
              <div className="space-y-2 rounded-md border bg-muted/20 p-3">
                <div className="text-xs font-medium text-muted-foreground">
                  기존 어젠다 기고서별 기록 ({legacyRecordedAgendaItems.length}건 보존됨)
                </div>
                <ul className="space-y-2">
                  {legacyRecordedAgendaItems.map((a) => {
                    const val = legacyLocal[a.id] ?? {
                      discussion: a.discussion ?? "",
                      outputDocs: a.outputDocs ?? "",
                    }
                    return (
                      <li key={a.id} className="space-y-1.5 rounded border bg-background p-2.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold">
                            {a.number} · {a.title}
                          </span>
                          <SaveStatus state={legacyState[a.id]} />
                        </div>
                        <Textarea
                          aria-label={`${a.number} 논의 내용`}
                          rows={2}
                          value={val.discussion}
                          disabled={isDisabled}
                          onChange={(e) =>
                            setLegacyLocal((all) => ({ ...all, [a.id]: { ...val, discussion: e.target.value } }))
                          }
                          onBlur={() => void saveLegacyAgendaNote(a.id)}
                        />
                        <Input
                          aria-label={`${a.number} Output N-Doc`}
                          value={val.outputDocs}
                          disabled={isDisabled}
                          placeholder="Output N-Doc (예: N604)"
                          onChange={(e) =>
                            setLegacyLocal((all) => ({ ...all, [a.id]: { ...val, outputDocs: e.target.value } }))
                          }
                          onBlur={() => void saveLegacyAgendaNote(a.id)}
                        />
                      </li>
                    )
                  })}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      {/* 5. 산출 문서 회람 (Output N-Doc 번호 배정·고정·업로드 전체 통합) */}
      <section
        id="checklist-outputs"
        className="overflow-hidden rounded-lg border"
        aria-label="산출 문서 회람"
      >
        {renderSectionHeader("outputs", "산출 문서 회람")}
        {!collapsed.outputs ? (
          <div className="space-y-4 p-4">
            {/* 시작 결과문서 번호 & 고정 & ZIP 다운로드 */}
            <div
              className="flex flex-wrap items-end gap-3 rounded-lg border bg-muted/20 p-3"
              aria-label="결과문서 번호"
            >
              <div className="space-y-1">
                <Label htmlFor="output-start-no">시작 결과문서 번호</Label>
                <Input
                  id="output-start-no"
                  className="w-36"
                  placeholder="N604"
                  value={startValue}
                  disabled={isDisabled || !meeting || locked}
                  onChange={(e) => setStartNo(e.target.value)}
                  onBlur={() => void saveStartNo()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur()
                  }}
                />
              </div>
              <label className="flex h-9 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={locked}
                  disabled={isDisabled || !meeting || (!locked && !startValue)}
                  onChange={(e) => void setLocked(e.target.checked)}
                />
                번호 고정
              </label>
              <p className="min-w-0 flex-1 text-sm text-muted-foreground">
                {allocatedNums.length
                  ? `N${Math.min(...allocatedNums)} ~ N${Math.max(...allocatedNums)} (배정 ${allocatedNums.length}건 · 업로드 ${outputs.length}건)`
                  : ""}
                {locked
                  ? " · 고정됨: 번호 제외를 변경하려면 고정을 먼저 풀어 주세요."
                  : !allocatedNums.length
                    ? "시작 결과문서 번호를 입력하면 기고서가 있는 Work Item부터 순서대로 결과문서 번호가 미리 배정됩니다."
                    : " · 기고서가 있는 Work Item에 번호가 미리 배정되며, ZIP 다운로드 시 파일명 앞에 번호(N###-)가 붙습니다."}
              </p>
              {canDownloadOutputs ? (
                <Button asChild variant="outline">
                  <a href={`/api/meetings/${meetingId}/contributions/download?kind=output`} download>
                    <Download className="mr-1 h-4 w-4" aria-hidden="true" />
                    결과문서 다운로드 (ZIP)
                  </a>
                </Button>
              ) : (
                <Button type="button" variant="outline" disabled>
                  <Download className="mr-1 h-4 w-4" aria-hidden="true" />
                  결과문서 다운로드 (ZIP)
                </Button>
              )}
              <div className="w-full">{errorFor("start")}</div>
            </div>

            {/* Work Item별 산출 문서 회람 확인 및 업로드 */}
            {hasWorkItems ? (
              <div className="space-y-2.5">
                <div className="text-xs font-medium text-muted-foreground">
                  Work Item별 배정 산출 문서 ({itemsWithOutputActivity.length}건)
                </div>
                {itemsWithOutputActivity.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    이번 회의에 기고서가 등록되거나 결과문서가 업로드된 Work Item이 아직 없습니다.
                  </p>
                ) : (
                  <ul className="space-y-2.5">
                    {itemsWithOutputActivity.map((item) => {
                      const itemInputs = inputsByItem(item.id)
                      const itemOutputs = outputsByItem(item.id)
                      const assignedNumbers = effectiveByWorkItem[item.id] ?? []
                      return (
                        <li
                          key={item.id}
                          className="grid gap-3 rounded-md border p-3 md:grid-cols-[1fr_210px] md:items-start"
                        >
                          <div className="min-w-0 space-y-1.5">
                            <div className="flex flex-wrap items-center gap-2 text-sm">
                              {assignedNumbers.length > 0 ? (
                                <span
                                  className="rounded border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-sm font-extrabold tabular-nums text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200"
                                  aria-label={`${item.shortId} 배정 결과문서 번호`}
                                >
                                  {assignedNumbers.join(", ")}
                                </span>
                              ) : null}
                              <span className="font-semibold">{wiLabel(item)}</span>
                              <span className="min-w-0 flex-1 break-words text-muted-foreground">
                                {item.shortTitle}
                              </span>
                              {outputNumberCheckbox(item)}
                            </div>
                            {itemInputs.length > 0 ? (
                              <div className="text-xs text-muted-foreground">
                                입력 기고서:{" "}
                                {itemInputs.map((c) => (
                                  <span key={c.id} className="mr-2 inline-flex items-center gap-1">
                                    <strong className="text-blue-700 dark:text-blue-300">{c.number ?? "—"}</strong>
                                    {fileLink(c)}
                                    {c.title ? <span>({c.title})</span> : null}
                                  </span>
                                ))}
                              </div>
                            ) : null}
                            {wiValue(item).trim() ? (
                              <p className="text-xs text-emerald-800 dark:text-emerald-300">
                                결정: {wiValue(item)}
                              </p>
                            ) : null}
                            {itemOutputs.length > 0 ? (
                              <div className="space-y-1 rounded border border-emerald-200 bg-emerald-50/40 px-2.5 py-2 dark:border-emerald-900 dark:bg-emerald-950/20">
                                <div className="text-xs font-medium text-emerald-800 dark:text-emerald-300">
                                  업로드한 결과문서 ({itemOutputs.length}건)
                                </div>
                                <ul className="space-y-1">
                                  {itemOutputs.map((c) => (
                                    <li key={c.id} className="flex items-center gap-2 text-sm">
                                      {outputBadge(c)}
                                      {fileLink(c)}
                                      <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                                        {formatLocalDateTime(c.createdAt)}
                                      </span>
                                      {delBtn(c)}
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            ) : null}
                            {errorFor(item.id)}
                          </div>
                          <DropZone
                            label={`${item.shortId} 결과문서`}
                            disabled={isDisabled}
                            onFile={(f) => void uploadOutput(f, { workItemId: item.id }, item.id)}
                          />
                        </li>
                      )
                    })}
                  </ul>
                )}

                {itemsWithoutOutputActivity.length > 0 ? (
                  <div className="pt-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-xs"
                      onClick={() => setShowNoInputWiUploads((v) => !v)}
                    >
                      {showNoInputWiUploads
                        ? "기고서 없던 Work Item 숨기기"
                        : `+ 입력 기고서가 없던 Work Item(${itemsWithoutOutputActivity.length}건)에도 결과문서 올리기`}
                    </Button>
                    {showNoInputWiUploads ? (
                      <ul className="mt-2 space-y-2">
                        {itemsWithoutOutputActivity.map((item) => (
                          <li
                            key={item.id}
                            className="grid gap-3 rounded-md border border-dashed p-3 md:grid-cols-[1fr_210px] md:items-center"
                          >
                            <div className="min-w-0 text-sm">
                              <span className="font-semibold">{wiLabel(item)}</span>{" "}
                              <span className="text-muted-foreground">{item.shortTitle}</span>
                              <div className="mt-1">{outputNumberCheckbox(item)}</div>
                              {errorFor(item.id)}
                            </div>
                            <DropZone
                              label={`${item.shortId} 결과문서`}
                              disabled={isDisabled}
                              onFile={(f) => void uploadOutput(f, { workItemId: item.id }, item.id)}
                            />
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* 그 밖의 결과문서 (신규 제안 초안, 리에종 회신문 등) */}
            <div className="space-y-2.5 border-t pt-3">
              <div className="text-xs font-medium text-muted-foreground">
                그 밖의 결과문서 (신규 PWI·TR 초안, 리에종 회신문, 일반 결과문서 등)
              </div>
              {otherOutputs.length > 0 ? (
                <ul className="space-y-2">
                  {otherOutputs.map((c) => (
                    <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border p-3 text-sm">
                      {outputBadge(c)}
                      {c.title && c.title !== c.fileName ? <span className="font-medium">{c.title}</span> : null}
                      <span className="flex min-w-0 flex-1 items-center justify-end gap-2">
                        {fileLink(c)}
                        <span className="shrink-0 text-xs text-muted-foreground">{formatLocalDateTime(c.createdAt)}</span>
                        {delBtn(c)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-muted-foreground">등록된 그 밖의 결과문서가 없습니다.</p>
              )}
              <div className="grid gap-3 rounded-md bg-muted/20 p-3 md:grid-cols-[1fr_210px] md:items-end">
                <div className="space-y-1">
                  <Label htmlFor="other-output-title">결과문서 제목 (선택, 미입력 시 파일명 사용)</Label>
                  <Input
                    id="other-output-title"
                    value={otherTitle}
                    maxLength={500}
                    disabled={isDisabled}
                    onChange={(e) => setOtherTitle(e.target.value)}
                    placeholder="예: Draft Liaison Statement to ITU-T SG13"
                  />
                  {errorFor("other")}
                </div>
                <DropZone label="그 밖의 결과문서" disabled={isDisabled} onFile={(f) => void uploadOtherOutput(f)} />
              </div>
            </div>
          </div>
        ) : null}
      </section>

      {/* 6. 코멘트·기고 요청 (WG 전용) */}
      {hasWorkItems ? (
        <section
          id="checklist-callForContributions"
          className="overflow-hidden rounded-lg border"
          aria-label="코멘트·기고 요청"
        >
          {renderSectionHeader("callForContributions", "코멘트·기고 요청")}
          {!collapsed.callForContributions ? (
            <div className="space-y-2 p-4">
              <p className="text-xs text-muted-foreground">
                이번 회의에 입력 기고서가 없었던 PWI 목록입니다. 종료(Termination)로 결정된 항목을 제외하고 자동으로 코멘트·기고 요청(Request for comments and contributions) 결의 대상이 됩니다.
              </p>
              {noInputPwis.length === 0 ? (
                <p className="text-sm text-muted-foreground">모든 PWI에 이번 회의 기고서가 제출되었습니다.</p>
              ) : (
                <div className="overflow-x-auto rounded border">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b bg-muted/40">
                      <tr>
                        <th className="px-3 py-2 font-medium">Designation</th>
                        <th className="px-3 py-2 font-medium">Latest Document</th>
                        <th className="px-3 py-2 font-medium">Title</th>
                        <th className="px-3 py-2 font-medium">2번(PWI 결정) 상태</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {noInputPwis.map((i) => {
                        const terminated = /종료|terminat/i.test(wiValue(i))
                        return (
                          <tr key={i.id} className={cn(terminated ? "line-through opacity-50" : "")}>
                            <td className="px-3 py-2 font-semibold">{wiLabel(i)}</td>
                            <td className="px-3 py-2 tabular-nums">{i.latestDoc}</td>
                            <td className="px-3 py-2">{i.shortTitle}</td>
                            <td className="px-3 py-2 text-muted-foreground">
                              {wiValue(i).trim() || "미입력 (기본: 기고 요청)"}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : null}
        </section>
      ) : null}

      {/* 7. 정보용 회람 */}
      <section
        id="checklist-infoDocs"
        className="overflow-hidden rounded-lg border"
        aria-label="정보용 회람"
      >
        {renderSectionHeader("infoDocs", "정보용 회람")}
        {!collapsed.infoDocs ? (
          <div className="space-y-2 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor="decision-infoDocs" className="text-sm">
                정보용 회람 문서 (Documents for circulation for information: Document | Title)
              </Label>
              <div className="flex flex-wrap items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-6 px-2 text-xs"
                  disabled={isDisabled}
                  onClick={() => appendDecisionLine("infoDocs", "Nxxx | Adopted Agenda")}
                >
                  + 승인된 안건(Adopted Agenda)
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-6 px-2 text-xs"
                  disabled={isDisabled}
                  onClick={() => appendDecisionLine("infoDocs", "Nxxx | Disposition of Comments (DoC)")}
                >
                  + DoC
                </Button>
                <SaveStatus state={decisionState.infoDocs} />
              </div>
            </div>
            <Textarea
              id="decision-infoDocs"
              rows={2}
              maxLength={4000}
              placeholder="승인된 안건, 회의록, DoC 등 정보용으로 회람할 문서번호와 제목 (해당 없으면 비워 두기)"
              value={decisionValue("infoDocs")}
              disabled={isDisabled}
              onChange={(e) => setLocalDecision((all) => ({ ...all, infoDocs: e.target.value }))}
              onBlur={() => void saveDecisionField("infoDocs")}
            />
          </div>
        ) : null}
      </section>

      {/* 8. 에디터 임명·확인 (WG 전용) */}
      {hasWorkItems ? (
        <section
          id="checklist-projectEditors"
          className="overflow-hidden rounded-lg border"
          aria-label="에디터 임명·확인"
        >
          {renderSectionHeader("projectEditors", "에디터 임명·확인")}
          {!collapsed.projectEditors ? (
            <div className="space-y-3 p-4">
              <div className="rounded bg-muted/40 p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <strong>Project Editors 탭 명단:</strong>{" "}
                    {editors.editors.length > 0
                      ? `${editors.editors.length}개 표준/프로젝트 등록됨 (${editors.sheetName})`
                      : `명단 없음 (${editors.error || "Work Items 탭에서 시트를 불러오세요"})`}
                  </span>
                  {editors.editors.length > 0 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-xs"
                      onClick={() => setShowEditorsTable((v) => !v)}
                    >
                      {showEditorsTable ? "명단 접기" : `전체 명단 보기 (${editors.editors.length}건)`}
                    </Button>
                  ) : null}
                </div>
                {showEditorsTable && editors.editors.length > 0 ? (
                  <div className="mt-2 max-h-60 overflow-y-auto rounded border bg-background">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 border-b bg-muted">
                        <tr>
                          <th className="px-2.5 py-1.5 font-medium">Designation</th>
                          <th className="px-2.5 py-1.5 font-medium">Project Editor</th>
                          <th className="px-2.5 py-1.5 font-medium">Title</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {editors.editors.map((ed, idx) => (
                          <tr key={`${ed.designation}-${idx}`}>
                            <td className="px-2.5 py-1.5 font-medium">{ed.designation}</td>
                            <td className="px-2.5 py-1.5">{ed.name}</td>
                            <td className="px-2.5 py-1.5 text-muted-foreground">{ed.title}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
              </div>
              <div className="space-y-1">
                <div className="flex items-baseline justify-between gap-2">
                  <Label htmlFor="decision-projectEditors" className="text-sm">
                    프로젝트 에디터 변경·추가 사항 (변경 없으면 비워 두세요 — 위 명단 전체가 그대로 확인됩니다)
                  </Label>
                  <SaveStatus state={decisionState.projectEditors} />
                </div>
                <Textarea
                  id="decision-projectEditors"
                  rows={2}
                  maxLength={4000}
                  placeholder="시트 명단과 달라지는 것만 입력: 프로젝트 번호, 추가·교체·제외할 에디터 이름"
                  value={decisionValue("projectEditors")}
                  disabled={isDisabled}
                  onChange={(e) => setLocalDecision((all) => ({ ...all, projectEditors: e.target.value }))}
                  onBlur={() => void saveDecisionField("projectEditors")}
                />
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* 9. 리에종 대표 */}
      <section
        id="checklist-liaisonReps"
        className="overflow-hidden rounded-lg border"
        aria-label="리에종 대표"
      >
        {renderSectionHeader("liaisonReps", "리에종 대표")}
        {!collapsed.liaisonReps ? (
          <div className="space-y-3 p-4">
            <div className="rounded bg-muted/40 p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <strong>Liaison Reps 탭 명단:</strong>{" "}
                  {liaison.reps.length > 0
                    ? `${liaison.reps.length}명 등록됨 (${liaison.sheetName})`
                    : `명단 없음 (${liaison.error || "시트 미동기화"})`}
                </span>
                {liaison.reps.length > 0 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-xs"
                    onClick={() => setShowLiaisonTable((v) => !v)}
                  >
                    {showLiaisonTable ? "명단 접기" : `전체 명단 보기 (${liaison.reps.length}명)`}
                  </Button>
                ) : null}
              </div>
              {showLiaisonTable && liaison.reps.length > 0 ? (
                <div className="mt-2 max-h-56 overflow-y-auto rounded border bg-background">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 border-b bg-muted">
                      <tr>
                        <th className="px-2.5 py-1.5 font-medium">Name</th>
                        <th className="px-2.5 py-1.5 font-medium">Liaison to</th>
                        <th className="px-2.5 py-1.5 font-medium">Topic & Notes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {liaison.reps.map((r, idx) => (
                        <tr key={`${r.name}-${idx}`}>
                          <td className="px-2.5 py-1.5 font-medium">{r.name}</td>
                          <td className="px-2.5 py-1.5">{r.liaisonTo}</td>
                          <td className="px-2.5 py-1.5 text-muted-foreground">{r.topic}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </div>
            <div className="space-y-1">
              <div className="flex items-baseline justify-between gap-2">
                <Label htmlFor="decision-liaisonReps" className="text-sm">
                  리에종 대표 변경·추가 사항 (변경 없으면 비워 두세요)
                </Label>
                <SaveStatus state={decisionState.liaisonReps} />
              </div>
              <Textarea
                id="decision-liaisonReps"
                rows={2}
                maxLength={4000}
                placeholder="시트(Liaison Reps 탭) 명단과 달라지는 것만 입력: 이름, 상대 기관(Liaison to), 주제(Topic)"
                value={decisionValue("liaisonReps")}
                disabled={isDisabled}
                onChange={(e) => setLocalDecision((all) => ({ ...all, liaisonReps: e.target.value }))}
                onBlur={() => void saveDecisionField("liaisonReps")}
              />
            </div>
          </div>
        ) : null}
      </section>

      {/* 10. 리에종 문서 발송 */}
      <section
        id="checklist-liaisonDocs"
        className="overflow-hidden rounded-lg border"
        aria-label="리에종 문서 발송"
      >
        {renderSectionHeader("liaisonDocs", "리에종 문서 발송")}
        {!collapsed.liaisonDocs ? (
          <div className="space-y-3 p-4">
            {liaisonCandidates.length > 0 ? (
              <div className="space-y-1.5 rounded bg-muted/40 p-3 text-xs">
                <div className="font-medium">리에종 관련 기고서·결과문서 후보 ({liaisonCandidates.length}건)</div>
                <ul className="space-y-1">
                  {liaisonCandidates.map((c) => (
                    <li key={c.id} className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        <strong>{c.number ?? "Nxxx"}</strong> · {c.title || c.fileName}{" "}
                        <span className="text-muted-foreground">
                          ({c.kind === "output" ? "결과문서" : "입력 기고서"})
                        </span>
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-6 px-2 text-xs"
                        disabled={isDisabled}
                        onClick={() =>
                          appendDecisionLine(
                            "liaisonDocs",
                            `${c.number ?? "Nxxx"} | ${c.title || c.fileName} | To: `,
                          )
                        }
                      >
                        + 발송 목록에 넣기
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div className="space-y-1">
              <div className="flex items-baseline justify-between gap-2">
                <Label htmlFor="decision-liaisonDocs" className="text-sm">
                  보낼 리에종 문서 (Document | Title | To)
                </Label>
                <SaveStatus state={decisionState.liaisonDocs} />
              </div>
              <Textarea
                id="decision-liaisonDocs"
                rows={2}
                maxLength={4000}
                placeholder="문서번호, 제목, 받는 곳(SDO·위원회, 예: ITU-T SG13, JTC 1/SC 27)"
                value={decisionValue("liaisonDocs")}
                disabled={isDisabled}
                onChange={(e) => setLocalDecision((all) => ({ ...all, liaisonDocs: e.target.value }))}
                onBlur={() => void saveDecisionField("liaisonDocs")}
              />
            </div>
          </div>
        ) : null}
      </section>

      {/* 11. 컨비너·AG·AHG / 차기 일정 / 감사 */}
      <section
        id="checklist-adminAndClosing"
        className="overflow-hidden rounded-lg border"
        aria-label="컨비너·AG·AHG / 차기 일정 / 감사"
      >
        {renderSectionHeader("adminAndClosing", "컨비너·AG·AHG / 차기 일정 / 감사")}
        {!collapsed.adminAndClosing ? (
          <div className="grid gap-3 p-4 md:grid-cols-2">
            <div className="space-y-1">
              <div className="flex items-baseline justify-between gap-2">
                <Label htmlFor="decision-groups" className="text-sm">
                  컨비너·AG·AHG {!hasWorkItems ? <span className="text-amber-700">(필수)</span> : null}
                </Label>
                <SaveStatus state={decisionState.groups} />
              </div>
              <Textarea
                id="decision-groups"
                rows={3}
                maxLength={4000}
                placeholder="컨비너 임기·재임명, AG·AHG 설립·연장·해산, ToR 변경"
                value={decisionValue("groups")}
                disabled={isDisabled}
                onChange={(e) => setLocalDecision((all) => ({ ...all, groups: e.target.value }))}
                onBlur={() => void saveDecisionField("groups")}
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-baseline justify-between gap-2">
                <Label htmlFor="decision-nextSchedule" className="text-sm">
                  차기 SC 회의 일정·기고 마감
                </Label>
                <SaveStatus state={decisionState.nextSchedule} />
              </div>
              <Textarea
                id="decision-nextSchedule"
                rows={3}
                maxLength={4000}
                placeholder="차기 SC 회의 시기·장소, WG 회의 일정, 기고 마감일"
                value={decisionValue("nextSchedule")}
                disabled={isDisabled}
                onChange={(e) => setLocalDecision((all) => ({ ...all, nextSchedule: e.target.value }))}
                onBlur={() => void saveDecisionField("nextSchedule")}
              />
            </div>

            <div className="space-y-1">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <Label htmlFor="decision-appreciation" className="text-sm">
                  감사 (Appreciation)
                </Label>
                <div className="flex items-center gap-1.5">
                  {meeting?.hostName ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-6 px-2 text-xs"
                      disabled={isDisabled}
                      onClick={() =>
                        appendDecisionLine(
                          "appreciation",
                          `Host appreciation: ${meeting.hostName}${meeting.city ? ` (${meeting.city})` : ""}`,
                        )
                      }
                    >
                      + 호스트({meeting.hostName}) 추가
                    </Button>
                  ) : null}
                  <SaveStatus state={decisionState.appreciation} />
                </div>
              </div>
              <Textarea
                id="decision-appreciation"
                rows={2}
                maxLength={4000}
                placeholder="호스트, 주최 기관, 도움 준 사람"
                value={decisionValue("appreciation")}
                disabled={isDisabled}
                onChange={(e) => setLocalDecision((all) => ({ ...all, appreciation: e.target.value }))}
                onBlur={() => void saveDecisionField("appreciation")}
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-baseline justify-between gap-2">
                <Label htmlFor="decision-other" className="text-sm">
                  기타 결정
                </Label>
                <SaveStatus state={decisionState.other} />
              </div>
              <Textarea
                id="decision-other"
                rows={2}
                maxLength={4000}
                placeholder="위에 없는 결정(SC 조치가 필요한 것)"
                value={decisionValue("other")}
                disabled={isDisabled}
                onChange={(e) => setLocalDecision((all) => ({ ...all, other: e.target.value }))}
                onBlur={() => void saveDecisionField("other")}
              />
            </div>
          </div>
        ) : null}
      </section>
    </div>
  )
}
