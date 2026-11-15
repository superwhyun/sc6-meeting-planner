"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import type React from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import type { Contribution } from "@/lib/meeting-workflow/contributions"
import { INPUT_EXTS, MAX_CONTRIBUTION_BYTES } from "@/lib/meeting-workflow/file-limits"
import { formatLocalDateTime } from "@/lib/meeting-workflow/format"
import type { Meeting } from "@/lib/meeting-workflow/schemas"
import type { MeetingWorkItemsOverview } from "@/lib/meeting-workflow/work-items"
import { cn } from "@/lib/utils"
import { Download, Trash2, Upload } from "lucide-react"
import { api } from "./api"

type Item = MeetingWorkItemsOverview["items"][number]
type RowState = "saving" | "saved" | "error"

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

/** 오른쪽 끝 결과문서 드롭존: 끌어놓기 또는 클릭해서 결과문서 하나 선택. */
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
        "flex min-h-[76px] cursor-pointer flex-col items-center justify-center gap-1 rounded-md border-2 border-dashed px-3 py-2 text-center text-xs text-muted-foreground transition-colors",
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

/** 빠른 입력: 누르면 결정 메모 끝에 문구가 붙는다(이어서 세부 내용을 적는다). */
const QUICK_PHRASES = [
  "CD 등록·회람",
  "CD 생략 후 DIS 등록",
  "DIS 등록",
  "FDIS 등록",
  "FDIS 생략 후 발간",
  "목표일 연장:",
  "NP 투표 회람",
  "TR로 전환",
  "PWI 종료",
  "리더·에디터 변경:",
  "Study Report 회람",
  "기고 요청(이번 기고 없음)",
]

/**
 * Meeting Minutes 탭:
 * - 상단: 결과문서(Output Document) 시작 번호·번호 고정·전체 ZIP 다운로드
 * - Work Item별: Input Contribution에서 매칭된 기고서 나열 + 이번 회의 결정 메모 + 오른쪽 끝 결과문서 드롭존
 * - 하단: 그 밖의 문서(Work Item 외 기고서별 논의 결과 기록 및 결과문서 업로드)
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
  const [inputs, setInputs] = useState<Contribution[]>([])
  const [outputs, setOutputs] = useState<Contribution[]>([])
  const [serverByWorkItem, setServerByWorkItem] = useState<Record<string, string[]>>({})
  const [local, setLocal] = useState<Record<string, string>>({})
  const [state, setState] = useState<Record<string, RowState>>({})
  const [otherNotes, setOtherNotes] = useState<Record<string, string>>({})
  const [otherState, setOtherState] = useState<Record<string, RowState>>({})
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState("")
  const [error, setError] = useState("")
  const [errorAt, setErrorAt] = useState<{ key: string; text: string } | null>(null)
  const [otherTitle, setOtherTitle] = useState("")
  const [startNo, setStartNo] = useState<string | null>(null)
  const startValue = startNo ?? meeting?.outputStartNo ?? ""

  const load = useCallback(async () => {
    const [wi, c] = await Promise.all([
      hasWorkItems
        ? api<{ overview: MeetingWorkItemsOverview }>(`/api/meetings/${meetingId}/work-items`)
        : Promise.resolve({
            ok: true as const,
            status: 200,
            body: { overview: { items: [] } as unknown as MeetingWorkItemsOverview },
          }),
      api<{
        contributions: Contribution[]
        inputs?: Contribution[]
        outputs?: Contribution[]
        outputNumbersByWorkItem?: Record<string, string[]>
      }>(`/api/meetings/${meetingId}/contributions?kind=output`),
    ])
    if (wi.ok) setItems(wi.body.overview.items.filter((i) => i.category !== "excluded"))
    else setError(wi.error)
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

  const value = (item: Item) => local[item.id] ?? item.decisionNote
  const otherNoteValue = (c: Contribution) => otherNotes[c.id] ?? c.decisionNote ?? ""

  async function save(item: Item) {
    const next = local[item.id]
    if (next === undefined || next === item.decisionNote) return
    setState((s) => ({ ...s, [item.id]: "saving" }))
    const res = await api<{ overview: MeetingWorkItemsOverview }>(`/api/meetings/${meetingId}/work-items`, {
      method: "PUT",
      json: { workItemId: item.id, decisionNote: next },
    })
    if (!res.ok) {
      console.error("[v0] 결정 메모 저장 실패:", res.error)
      setState((s) => ({ ...s, [item.id]: "error" }))
      return
    }
    setItems(res.body.overview.items.filter((i) => i.category !== "excluded"))
    setLocal((all) => {
      const { [item.id]: _done, ...rest } = all
      return rest
    })
    setState((s) => ({ ...s, [item.id]: "saved" }))
  }

  async function saveOtherNote(c: Contribution) {
    const next = otherNotes[c.id]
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

  function addPhrase(item: Item, phrase: string) {
    const cur = value(item).trimEnd()
    setLocal((all) => ({
      ...all,
      [item.id]: cur ? `${cur}${/[.;:]$/.test(cur) ? "" : ";"} ${phrase} ` : `${phrase} `,
    }))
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

  const inputsByItem = (id: string) => inputs.filter((c) => c.workItemId === id)
  const outputsByItem = (id: string) => outputs.filter((c) => c.workItemId === id)
  const otherInputs = inputs.filter((c) => !c.workItemId)
  const otherOutputs = outputs.filter((c) => !c.workItemId)
  const recorded = (items ?? []).filter((i) => Boolean(value(i).trim())).length
  const otherRecorded = otherInputs.filter((c) => Boolean(otherNoteValue(c).trim())).length
  const locked = !!meeting?.outputNumbersLocked
  const parsedStartMatch = startValue.match(/(\d+)/)
  const parsedStart = parsedStartMatch ? Number(parsedStartMatch[1]) : null
  const effectiveByWorkItem: Record<string, string[]> = (() => {
    if (locked || parsedStart === null) return serverByWorkItem
    const map: Record<string, string[]> = {}
    let cursor = parsedStart
    for (const item of items ?? []) {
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
  const numbered = outputs.filter((c) => c.number)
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

  return (
    <div className="space-y-4" data-testid="work-item-decisions">
      <section className="flex flex-wrap items-end gap-3 rounded-lg border bg-muted/20 p-4" aria-label="결과문서 번호">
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
            ? " · 고정됨: 이후 추가 등록분은 마지막 번호 다음 번호를 받습니다."
            : !allocatedNums.length
              ? "시작 결과문서 번호를 입력하면 기고서가 있는 Work Item부터 순서대로 결과문서 번호가 미리 배정됩니다."
              : " · 기고서가 있는 Work Item에 번호가 미리 배정되며, ZIP 다운로드 시 파일명 앞에 번호(N###-)가 붙습니다."}
        </p>
        {numbered.length && numbered.length === outputs.length ? (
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
      </section>

      {message ? <p role="status" className="text-sm text-green-700">{message}</p> : null}
      {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}

      {hasWorkItems ? (
        <section className="space-y-3 rounded-lg border p-4" aria-label="Work Item별 결정">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h3 className="font-semibold">
                Work Item별 결정 및 결과문서 {items?.length ? `(결정 ${recorded}/${items.length}건 · 결과문서 ${outputs.filter((c) => c.workItemId).length}건)` : ""}
              </h3>
              <p className="text-xs text-muted-foreground">
                Input Contribution 탭에서 매칭된 기고서가 각 Work Item 아래에 나열됩니다. 회의 결정을 적고 오른쪽 끝 드롭존에 결과문서를 업로드하세요.
              </p>
            </div>
          </div>
          {items === null ? <p className="text-sm text-muted-foreground">불러오는 중…</p> : null}
          {items?.length === 0 ? (
            <p className="text-sm text-amber-700">Work Item이 없습니다. 회의 정보 → Work Items 탭에서 구글 시트를 불러오세요.</p>
          ) : null}
          <ul className="space-y-3">
            {(items ?? []).map((item) => {
              const st = state[item.id]
              const itemInputs = inputsByItem(item.id)
              const itemOutputs = outputsByItem(item.id)
              const assignedNumbers = effectiveByWorkItem[item.id] ?? []
              const hasActivity = Boolean(value(item).trim() || itemOutputs.length)
              return (
                <li
                  key={item.id}
                  className={cn(
                    "space-y-2.5 rounded-md border p-3",
                    hasActivity ? "border-green-300 bg-green-50/20 dark:border-green-900 dark:bg-green-950/10" : "",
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
                      {item.pwi2YearStatus === "over_2y"
                        ? ` · 2년 초과 (${item.twoYearDeadline})`
                        : item.pwi2YearStatus === "near_2y"
                          ? ` · 2년 도래 (${item.twoYearDeadline})`
                          : ""}
                    </span>
                    <span className="text-xs text-muted-foreground" role="status">
                      {st === "saving" ? (
                        "저장 중…"
                      ) : st === "saved" ? (
                        "저장됨"
                      ) : st === "error" ? (
                        <span className="text-red-600">저장 실패 — 다시 시도하세요</span>
                      ) : (
                        ""
                      )}
                    </span>
                  </div>

                  {itemInputs.length > 0 ? (
                    <div className="space-y-1 rounded bg-muted/40 px-2.5 py-2 text-xs">
                      <div className="font-medium text-muted-foreground">할당된 입력 기고서 ({itemInputs.length}건)</div>
                      <ul className="space-y-1">
                        {itemInputs.map((c) => (
                          <li key={c.id} className="flex flex-wrap items-center gap-2 text-sm">
                            <span className="w-14 shrink-0 font-bold tabular-nums text-blue-700 dark:text-blue-300">
                              {c.number ?? "—"}
                            </span>
                            {fileLink(c)}
                            {c.title ? <span className="text-xs text-muted-foreground">· {c.title}</span> : null}
                            <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                              {formatLocalDateTime(c.createdAt)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">할당된 입력 기고서 없음</p>
                  )}

                  <div className="grid gap-3 md:grid-cols-[1fr_210px] md:items-start">
                    <div className="min-w-0 space-y-2">
                      <div className="flex flex-wrap gap-1">
                        {QUICK_PHRASES.map((p) => (
                          <Button
                            key={p}
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-6 px-2 text-xs"
                            disabled={isDisabled}
                            onClick={() => addPhrase(item, p)}
                          >
                            {p}
                          </Button>
                        ))}
                      </div>
                      <Textarea
                        aria-label={`${item.shortId} 결정 메모`}
                        rows={2}
                        maxLength={4000}
                        placeholder="예: DIS 등록, DIS 투표 후 2027-06 FDIS 목표 / 목표일 2027-11로 12개월 연장 / Study Report 회람"
                        value={value(item)}
                        disabled={isDisabled}
                        onChange={(e) => setLocal((all) => ({ ...all, [item.id]: e.target.value }))}
                        onBlur={() => void save(item)}
                      />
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
                    <div className="flex flex-col items-stretch gap-1.5">
                      <DropZone
                        label={`${item.shortId} 결과문서`}
                        disabled={isDisabled}
                        onFile={(f) => void uploadOutput(f, { workItemId: item.id }, item.id)}
                      />
                      {assignedNumbers.length > 0 ? (
                        <div
                          className="rounded-md border border-emerald-300 bg-emerald-50/80 px-3 py-1.5 text-center dark:border-emerald-800 dark:bg-emerald-950/40"
                          aria-label={`${item.shortId} 배정 결과문서 번호`}
                        >
                          <span className="block text-[11px] font-medium text-emerald-800 dark:text-emerald-300">
                            배정 결과문서 번호
                          </span>
                          <span className="block text-2xl font-extrabold tracking-tight tabular-nums text-emerald-700 dark:text-emerald-200">
                            {assignedNumbers.join(", ")}
                          </span>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        </section>
      ) : null}

      <section className="space-y-3 rounded-lg border border-dashed p-4" aria-label="그 밖의 문서 및 결과문서">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-semibold">
            {hasWorkItems ? (
              <>
                그 밖의 문서 및 결과문서{" "}
                <span className="text-sm font-normal text-muted-foreground">
                  (Work Item 외: 리에종, 신규 제안, 일반 안건 등{otherInputs.length ? ` · 논의 기록 ${otherRecorded}/${otherInputs.length}건` : ""})
                </span>
              </>
            ) : (
              <>기고서별 논의 기록 및 결과문서 {otherInputs.length ? `(${otherRecorded}/${otherInputs.length}건 기록)` : ""}</>
            )}
          </h3>
        </div>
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
                    noteVal.trim() ? "border-green-300 bg-green-50/20 dark:border-green-900 dark:bg-green-950/10" : "",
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
                      <span className="text-muted-foreground" role="status">
                        {st === "saving" ? (
                          "저장 중…"
                        ) : st === "saved" ? (
                          "저장됨"
                        ) : st === "error" ? (
                          <span className="text-red-600">저장 실패 — 다시 시도하세요</span>
                        ) : (
                          ""
                        )}
                      </span>
                    </span>
                  </div>
                  <Textarea
                    aria-label={`${c.number ?? c.title ?? c.fileName} 논의 메모`}
                    rows={2}
                    maxLength={4000}
                    placeholder="이 기고서에 대한 논의 결과·합의 사항·후속 조치를 적으세요 (칸을 벗어나면 자동 저장)"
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
          <p className="text-sm text-muted-foreground">Input Contribution 탭에 등록된 그 밖의 문서가 없습니다.</p>
        )}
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
          <p className="text-sm text-muted-foreground">등록된 그 밖의 결과문서가 없습니다.</p>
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
      </section>
    </div>
  )
}
