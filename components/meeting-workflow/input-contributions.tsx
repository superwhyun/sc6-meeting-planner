"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import type React from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import type { Contribution } from "@/lib/meeting-workflow/contributions"
import { CONTRIBUTION_EXTS, MAX_CONTRIBUTION_BYTES } from "@/lib/meeting-workflow/file-limits"
import { formatLocalDateTime } from "@/lib/meeting-workflow/format"
import type { Meeting } from "@/lib/meeting-workflow/schemas"
import type { MeetingWorkItemsOverview } from "@/lib/meeting-workflow/work-items"
import { cn } from "@/lib/utils"
import { Download, Trash2, Upload } from "lucide-react"
import { api } from "./api"

type WorkItem = MeetingWorkItemsOverview["items"][number]

const ACCEPT = CONTRIBUTION_EXTS.map((ext) => `.${ext}`).join(",")

function checkFile(file: File): string | null {
  if (!(CONTRIBUTION_EXTS as readonly string[]).includes(file.name.split(".").pop()?.toLowerCase() ?? "")) return `${file.name}: 지원하지 않는 파일 형식입니다 (${CONTRIBUTION_EXTS.join(", ")})`
  if (file.size === 0) return `${file.name}: 빈 파일입니다.`
  if (file.size > MAX_CONTRIBUTION_BYTES) return `${file.name}: ${(file.size / 1024 / 1024).toFixed(1)}MB — 파일당 최대 ${MAX_CONTRIBUTION_BYTES / 1024 / 1024}MB까지 올릴 수 있습니다.`
  return null
}

/** 작은 드롭존: 끌어놓기 또는 클릭해서 파일 하나 선택. */
function DropZone({ label, disabled, onFile }: { label: string; disabled: boolean; onFile: (file: File) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const take = (files: FileList | null | undefined) => { const f = files?.[0]; if (f && !disabled) onFile(f) }
  return (
    <div
      role="group"
      aria-label={label}
      onDragOver={(e: React.DragEvent) => { e.preventDefault(); if (!disabled) setOver(true) }}
      onDragLeave={() => setOver(false)}
      onDrop={(e: React.DragEvent) => { e.preventDefault(); setOver(false); take(e.dataTransfer.files) }}
      onClick={() => !disabled && input.current?.click()}
      className={cn("flex cursor-pointer items-center justify-center gap-2 rounded-md border-2 border-dashed px-3 py-2 text-xs text-muted-foreground transition-colors", disabled ? "opacity-60" : over ? "border-blue-500 bg-blue-50 dark:bg-blue-950/20" : "hover:border-blue-400 hover:bg-muted/30")}
    >
      <Upload className="h-4 w-4" aria-hidden="true" />
      <span>{over ? "여기에 놓으세요" : "파일을 끌어다 놓거나 클릭"}</span>
      <input ref={input} type="file" className="sr-only" accept={ACCEPT} aria-label={`${label} 파일 선택`} disabled={disabled} onChange={(e) => { const files = e.currentTarget.files; take(files); e.currentTarget.value = "" }} onClick={(e) => e.stopPropagation()} />
    </div>
  )
}

/** Input Contribution 탭: Work Item별 제출 현황과 Work Item 외 문서 등록. */
export function InputContributions({ meetingId, meeting, onMeetingChange, hasWorkItems = true }: { meetingId: string; meeting?: Meeting; onMeetingChange?: (meeting: Meeting) => void; hasWorkItems?: boolean }) {
  const [items, setItems] = useState<WorkItem[] | null>(null)
  const [contributions, setContributions] = useState<Contribution[]>([])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState("")
  const [other, setOther] = useState({ title: "", submitterName: "", submitterEmail: "" })
  const [errorAt, setErrorAt] = useState<{ key: string; text: string } | null>(null)
  const [startNo, setStartNo] = useState<string | null>(null)
  const startValue = startNo ?? meeting?.contributionStartNo ?? ""

  const load = useCallback(async () => {
    const [wi, c] = await Promise.all([
      hasWorkItems ? api<{ overview: MeetingWorkItemsOverview }>(`/api/meetings/${meetingId}/work-items`) : Promise.resolve({ ok: true as const, status: 200, body: { overview: { items: [] } as unknown as MeetingWorkItemsOverview } }),
      api<{ contributions: Contribution[] }>(`/api/meetings/${meetingId}/contributions`),
    ])
    if (wi.ok) setItems(wi.body.overview.items.filter((i) => i.category !== "excluded"))
    else setItems([])
    if (c.ok) setContributions(c.body.contributions)
    else setMessage(c.error)
  }, [meetingId, hasWorkItems])
  useEffect(() => {
    const t = setTimeout(() => void load(), 0)
    return () => clearTimeout(t)
  }, [load])

  async function saveStartNo() {
    if (!meeting || startNo === null || startNo.trim() === (meeting.contributionStartNo ?? "")) return
    const value = startNo.trim().toUpperCase().replace(/^N?\s*/, (m) => (m ? "N" : ""))
    const res = await api<{ meeting: Meeting }>(`/api/meetings/${meetingId}`, { method: "PUT", json: { meeting: { contributionStartNo: value }, version: meeting.version } })
    if (!res.ok) { setErrorAt({ key: "start", text: res.error }); return }
    setErrorAt(null)
    setStartNo(null)
    onMeetingChange?.(res.body.meeting)
    await load()
  }
  async function setLocked(locked: boolean) {
    if (!locked && !confirm("번호 고정을 풀까요?\n번호가 다시 화면 순서대로 매겨져 이미 알린 번호가 바뀔 수 있습니다.")) return
    setBusy(true)
    try {
      const res = await api<{ meeting: Meeting }>(`/api/meetings/${meetingId}/contributions/lock`, { json: { locked } })
      if (!res.ok) { setErrorAt({ key: "start", text: res.error }); return }
      setErrorAt(null)
      onMeetingChange?.(res.body.meeting)
      setMessage(locked ? "번호를 고정했습니다. 이후 등록하는 기고서는 마지막 번호 다음 번호를 받습니다." : "번호 고정을 풀었습니다.")
      await load()
    } finally { setBusy(false) }
  }
  async function upload(file: File, meta: Record<string, string>, key: string) {
    const problem = checkFile(file)
    if (problem) { setErrorAt({ key, text: problem }); return false }
    setErrorAt(null)
    setBusy(true)
    try {
      const form = new FormData()
      form.append("file", file)
      for (const [k, v] of Object.entries(meta)) form.append(k, v)
      const res = await api<{ contribution: Contribution }>(`/api/meetings/${meetingId}/contributions`, { form })
      if (!res.ok) { setErrorAt({ key, text: res.error }); return false }
      setMessage(`${file.name}을(를) 등록했습니다.`)
      await load()
      return true
    } finally { setBusy(false) }
  }
  async function uploadOther(file: File) {
    if (!other.title.trim()) { setErrorAt({ key: "other", text: "먼저 문서 제목을 입력하세요." }); return }
    if (await upload(file, other, "other")) setOther({ title: "", submitterName: "", submitterEmail: "" })
  }
  async function setNumber(c: Contribution) {
    const value = prompt(
      `${c.title || c.fileName}\n\n이미 받은 문서 번호를 입력하세요 (예: N593).\n다른 기고서의 자동 번호는 이 번호를 건너뜁니다.\n비우고 확인하면 자동 번호로 돌아갑니다.`,
      c.manualNumber ? (c.number ?? "") : "",
    )
    if (value === null) return
    setBusy(true)
    try {
      const res = await api(`/api/meetings/${meetingId}/contributions/${c.id}`, { method: "PUT", json: { manualNumber: value.trim() } })
      if (!res.ok) { alert(res.error); return }
      setMessage(value.trim() ? `${c.title || c.fileName}: 번호를 ${value.trim().toUpperCase().replace(/^N?\s*/, "N")}(으)로 지정했습니다.` : `${c.title || c.fileName}: 자동 번호로 되돌렸습니다.`)
      await load()
    } finally { setBusy(false) }
  }
  async function remove(c: Contribution) {
    if (!confirm(`${c.title || c.fileName}\n\n이 기고서를 삭제할까요?`)) return
    setBusy(true)
    try {
      const res = await api(`/api/meetings/${meetingId}/contributions/${c.id}`, { method: "DELETE" })
      if (!res.ok) { setMessage(res.error); return }
      await load()
    } finally { setBusy(false) }
  }

  const byItem = (id: string) => contributions.filter((c) => c.workItemId === id)
  const others = contributions.filter((c) => !c.workItemId)
  const submitted = (items ?? []).filter((i) => byItem(i.id).length > 0).length
  const numbered = contributions.filter((c) => c.number)
  const nums = numbered.map((c) => Number(c.number!.slice(1)))
  const locked = !!meeting?.contributionNumbersLocked
  const errorFor = (key: string) => errorAt?.key === key ? <p role="alert" className="text-sm text-red-600">{errorAt.text}</p> : null
  const numberBadge = (c: Contribution) => (
    <button type="button" disabled={busy} onClick={() => void setNumber(c)} title={c.manualNumber ? "직접 지정한 번호 (눌러서 변경·해제)" : "눌러서 이미 받은 번호를 직접 지정"} aria-label={`${c.fileName} 번호 ${c.number ?? "없음"}${c.manualNumber ? " (직접 지정)" : ""} — 번호 지정`}
      className="flex w-16 shrink-0 flex-col items-start rounded text-left hover:bg-blue-50 disabled:opacity-60 dark:hover:bg-blue-950/30">
      <span className="text-lg font-bold tabular-nums text-blue-700 dark:text-blue-300">{c.number ?? "—"}</span>
      {c.manualNumber ? <span className="text-[10px] leading-none text-amber-700 dark:text-amber-300">직접 지정</span> : null}
    </button>
  )
  const fileLink = (c: Contribution) => <a href={`/api/meetings/${meetingId}/inputs/${c.inputId}/download`} className="min-w-0 break-all underline">{c.fileName}</a>
  const del = (c: Contribution) => <Button type="button" variant="ghost" size="icon" className="h-7 w-7 shrink-0 text-muted-foreground hover:text-red-600" aria-label={`${c.fileName} 삭제`} disabled={busy} onClick={() => void remove(c)}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>

  return (
    <div className="space-y-5" data-testid="input-contributions">
      <section className="flex flex-wrap items-end gap-3 rounded-lg border bg-muted/20 p-4" aria-label="기고서 번호">
        <div className="space-y-1">
          <Label htmlFor="contribution-start-no">시작 기고서 번호</Label>
          <Input id="contribution-start-no" className="w-36" placeholder="N590" value={startValue} disabled={busy || !meeting || locked} onChange={(e) => setStartNo(e.target.value)} onBlur={() => void saveStartNo()} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur() }} />
        </div>
        <label className="flex h-9 items-center gap-2 text-sm">
          <input type="checkbox" checked={locked} disabled={busy || !meeting || (!locked && !startValue)} onChange={(e) => void setLocked(e.target.checked)} />
          번호 고정
        </label>
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">
          {numbered.length ? `N${Math.min(...nums)} ~ N${Math.max(...nums)} (${numbered.length}건)` : ""}
          {locked ? " · 고정됨: 이후 등록분은 마지막 번호 다음 번호를 받습니다." : contributions.length && !numbered.length ? "시작 번호를 입력하면 화면 순서대로 번호가 붙습니다." : !contributions.length ? "화면 순서(Work Item 순서, 그다음 그 밖의 문서)대로 시작 번호부터 1씩 증가하는 번호가 붙습니다." : " · 화면 순서대로 번호가 붙습니다(추가·삭제 시 다시 매김)."}
          {contributions.length ? " 이미 번호를 받은 기고서는 번호를 눌러 직접 지정하세요(자동 번호는 그 번호를 건너뜁니다)." : ""}
        </p>
        {numbered.length && numbered.length === contributions.length
          ? <Button asChild variant="outline"><a href={`/api/meetings/${meetingId}/contributions/download`} download><Download className="mr-1 h-4 w-4" aria-hidden="true" />전체 다운로드 (ZIP)</a></Button>
          : <Button type="button" variant="outline" disabled><Download className="mr-1 h-4 w-4" aria-hidden="true" />전체 다운로드 (ZIP)</Button>}
        <div className="w-full">{errorFor("start")}</div>
      </section>
      {message ? <p role="status" className="text-sm">{message}</p> : null}

      {hasWorkItems ? <section className="space-y-3 rounded-lg border p-4" aria-label="Work Item 기고서">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-semibold">Work Item 기고서</h2>
          {items?.length ? <span className="text-sm text-muted-foreground">제출 {submitted} / {items.length}</span> : null}
        </div>
        {items === null ? <p className="text-sm text-muted-foreground">불러오는 중…</p> : null}
        {items?.length === 0 ? <p className="text-sm text-muted-foreground">이 회의에는 Work Item이 없습니다. 아래 &apos;그 밖의 문서&apos;로 등록하세요.</p> : null}
        <ul className="space-y-2">
          {(items ?? []).map((item) => {
            const files = byItem(item.id)
            return (
              <li key={item.id} className={cn("space-y-2 rounded-md border p-3", files.length ? "border-green-300 bg-green-50/40 dark:border-green-900 dark:bg-green-950/10" : "")}>
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className={cn("rounded px-1.5 py-0.5 text-xs font-medium", files.length ? "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300" : "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300")}>{files.length ? `제출됨 ${files.length}` : "미제출"}</span>
                  <span className="font-semibold">{item.shortId}</span>
                  <span className="min-w-0 flex-1 break-words">{item.shortTitle}{item.acronym ? ` (${item.acronym})` : ""}</span>
                </div>
                {files.length ? <ul className="space-y-1">{files.map((c) => <li key={c.id} className="flex items-center gap-2 text-sm">{numberBadge(c)}{fileLink(c)}<span className="ml-auto shrink-0 text-xs text-muted-foreground">{formatLocalDateTime(c.createdAt)}</span>{del(c)}</li>)}</ul> : null}
                <DropZone label={`${item.shortId} 기고서`} disabled={busy} onFile={(f) => void upload(f, { workItemId: item.id }, item.id)} />
                {errorFor(item.id)}
              </li>
            )
          })}
        </ul>
      </section> : null}

      <section className="space-y-3 rounded-lg border border-dashed p-4" aria-label="그 밖의 문서">
        {hasWorkItems
          ? <h2 className="font-semibold">그 밖의 문서 <span className="text-sm font-normal text-muted-foreground">(Work Item 외: 리에종, 신규 제안, 일반 안건 등)</span></h2>
          : <h2 className="font-semibold">기고서</h2>}
        {others.length ? (
          <ul className="space-y-2">{others.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border p-3 text-sm">
              {numberBadge(c)}
              <span className="font-medium">{c.title}</span>
              <span className="text-muted-foreground">{[c.submitterName, c.submitterEmail].filter(Boolean).join(" · ") || "제출자 미기재"}</span>
              <span className="flex min-w-0 flex-1 items-center justify-end gap-2">{fileLink(c)}{del(c)}</span>
            </li>
          ))}</ul>
        ) : <p className="text-sm text-muted-foreground">등록된 문서가 없습니다.</p>}
        <div className="space-y-2 rounded-md bg-muted/20 p-3">
          <div className="grid gap-2 sm:grid-cols-3">
            <div className="space-y-1 sm:col-span-3"><Label htmlFor="other-title">문서 제목 <span className="text-red-600">*</span></Label><Input id="other-title" value={other.title} maxLength={500} disabled={busy} onChange={(e) => setOther({ ...other, title: e.target.value })} placeholder="예: Liaison statement from ITU-T SG13" /></div>
            <div className="space-y-1"><Label htmlFor="other-name">제출자 이름</Label><Input id="other-name" value={other.submitterName} maxLength={200} disabled={busy} onChange={(e) => setOther({ ...other, submitterName: e.target.value })} /></div>
            <div className="space-y-1 sm:col-span-2"><Label htmlFor="other-email">제출자 이메일</Label><Input id="other-email" type="email" value={other.submitterEmail} maxLength={320} disabled={busy} onChange={(e) => setOther({ ...other, submitterEmail: e.target.value })} /></div>
          </div>
          <DropZone label="그 밖의 문서" disabled={busy} onFile={(f) => void uploadOther(f)} />
          {errorFor("other")}
          <p className="text-xs text-muted-foreground">제목을 입력한 뒤 파일을 올리면 위 목록에 추가됩니다. {CONTRIBUTION_EXTS.join(" · ").toUpperCase()} · 파일당 {MAX_CONTRIBUTION_BYTES / 1024 / 1024}MB</p>
        </div>
      </section>
    </div>
  )
}
