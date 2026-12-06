"use client"

import { useCallback, useEffect, useRef, useState } from "react"

import { EventType } from "@ag-ui/core"
import { EventSchemas } from "@ag-ui/core/schemas"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { jobSnapshotSchema, type JobSnapshot } from "@/lib/meeting-workflow/agent/ag-ui"
import type { AgentArtifact, AgentJob, MeetingInput } from "@/lib/meeting-workflow/agent/jobs"
import type { JobProgress } from "@/lib/meeting-workflow/agent/progress"
import { AGENT_TASKS, AGENT_TASK_LABELS, NON_WG_HIDDEN_TASKS, taskPromptFor, type AgentTask } from "@/lib/meeting-workflow/agent/prompt"
import { meetingGroupType, type GroupType, type Meeting, type MeetingInput as MeetingFormInput } from "@/lib/meeting-workflow/schemas"
import { INPUT_EXTS, MAX_INPUT_BYTES, MAX_UPLOAD_FILES, MAX_UPLOAD_TOTAL_BYTES, RESOLUTION_RECOMMENDATION_NOTE } from "@/lib/meeting-workflow/file-limits"
import { formatLocalDateTime } from "@/lib/meeting-workflow/format"
import { ChevronDown, ChevronRight, Trash2 } from "lucide-react"
import { api } from "./api"
import { JobProgressView } from "./job-progress"
import { MeetingFileDropzone } from "./meeting-file-dropzone"
import { InputContributions } from "./input-contributions"
import { MeetingTemplateControls } from "./meeting-template-controls"
import { WorkItemDecisions } from "./work-item-decisions"

type Overview = {
  jobs: Array<AgentJob & { progress?: JobProgress }>
  inputs: MeetingInput[]
  documents: AgentArtifact[]
}
type Draft = { prompt: string; inputIds: string[]; wgListId?: string; scListId?: string }
type ListSlot = "wgListId" | "scListId"
const LIST_SLOTS: Array<{ key: ListSlot; label: string; hint: string }> = [
  { key: "wgListId", label: "1. WG 문서 목록 (CSV)", hint: "목록의 모든 문서가 어젠다에 반영됩니다." },
  { key: "scListId", label: "2. SC 문서 목록 (CSV)", hint: "4·5·6절에 해당하는 문서만 반영됩니다." },
]
/** 올린 목록 파일 표시(note). 삭제하거나 새로 올리기 전까지 다시 열어도 이 파일을 계속 쓴다. */
const LIST_NOTES: Record<ListSlot, string> = { wgListId: "final-agenda:wg-list", scListId: "final-agenda:sc-list" }
const defaultDraft = (task: AgentTask, groupType: GroupType = "WG"): Draft => ({ prompt: taskPromptFor(task, groupType), inputIds: [] })
const ACTIVE = ["queued", "running"]
/** 첨부 파일 없이 앱 데이터만으로 만드는 단계 (Minutes·Recommendations·Resolutions는 Meeting Minutes 체크리스트와 이전 문서를 자동으로 사용) */
const NO_ATTACHMENT_TASKS: readonly AgentTask[] = ["calling_notice", "draft_agenda", "meeting_minutes", "draft_recommendations", "draft_resolutions"]
/** 프롬프트를 기본으로 접어 두는 단계 (필요할 때 펼쳐서 확인·수정) */
const COLLAPSED_PROMPT_TASKS: readonly AgentTask[] = ["meeting_minutes", "draft_recommendations", "draft_resolutions"]
const download = (meetingId: string, id: string) => `/api/meetings/${meetingId}/artifacts/${id}/download`

type CallingNoticeFieldDef = {
  key: Exclude<keyof MeetingFormInput, "agendaItems" | "timetable" | "mode" | "contributionNumbersLocked" | "outputNumbersLocked" | "meetingDecisions">
  label: string
  type?: string
  placeholder?: string
  when?: (m: Meeting) => boolean
}

const CALLING_NOTICE_FIELDS: CallingNoticeFieldDef[] = [
  { key: "authority", label: "승인 근거 결의안 (Authority)", placeholder: "the Resolution 6.1.2 of JTC 1/SC 6 August 2025 meeting in Jeonju, Korea" },
  { key: "docNumber", label: "문서번호 (선택, 미입력 시 Nxxx)", placeholder: "N580" },
  { key: "startDate", label: "시작일", type: "date" },
  { key: "endDate", label: "종료일", type: "date" },
  { key: "country", label: "국가", when: (m) => m.mode !== "virtual" },
  { key: "city", label: "도시", when: (m) => m.mode !== "virtual" },
  { key: "venue", label: "회의장 이름", placeholder: "Sunport Hall Takamatsu", when: (m) => m.mode !== "virtual" },
  { key: "venueAddress", label: "회의장 주소", placeholder: "2-1 Sunport, Takamatsu, Kagawa, Japan", when: (m) => m.mode !== "virtual" },
  { key: "logisticsRef", label: "Practical information 참조 문서 (선택)", placeholder: "SC 6 N18900 - Practical information", when: (m) => m.mode !== "virtual" },
  { key: "zoomUrl", label: "Zoom·온라인 회의 링크", type: "url", placeholder: "https://…", when: (m) => m.mode !== "in_person" },
  { key: "convenor", label: "의장·컨비너" },
  { key: "convenorContact", label: "의장·컨비너 연락처(이메일·전화)" },
  { key: "hostName", label: "주최 측 담당자(Host)", when: (m) => m.mode !== "virtual" },
  { key: "hostContact", label: "주최 측 연락처(이메일·전화)", when: (m) => m.mode !== "virtual" },
  { key: "secretariatContact", label: "SC 간사(Secretariat) 이름·이메일", placeholder: "Ms. Se Jin Kim (sejin7120@tta.or.kr)" },
  { key: "registrationDeadline", label: "참가 등록 마감일", type: "date" },
  { key: "registrationUrl", label: "참가 등록 URL", type: "url", placeholder: "https://sd.iso.org/meetings/…" },
  { key: "contributionsDeadline", label: "기고서 제출 마감일", type: "date" },
]

export function HermesWorkspace({
  meetingId,
  meeting,
  generationBlocked = false,
  onMeetingChange,
}: {
  meetingId: string
  meeting?: Meeting
  generationBlocked?: boolean
  onMeetingChange?: (meeting: Meeting) => void
}) {
  const [data, setData] = useState<Overview | null>(null)
  const [task, setTask] = useState<AgentTask>("calling_notice")
  const [showContributions, setShowContributions] = useState(false)
  const [drafts, setDrafts] = useState<Partial<Record<AgentTask, Draft>>>({})
  const [busy, setBusy] = useState(false)
  const uploading = useRef(false)
  const [message, setMessage] = useState("")
  const [error, setError] = useState("")
  const [connection, setConnection] = useState("")
  const [cnPatch, setCnPatch] = useState<Partial<Record<CallingNoticeFieldDef["key"], string>>>({})
  const [showAllCnFields, setShowAllCnFields] = useState(false)
  const [promptOpen, setPromptOpen] = useState<Partial<Record<AgentTask, boolean>>>({})
  const [snapshot, setSnapshot] = useState<JobSnapshot | null>(null)
  const appliedLoad = useRef(0)
  const nextLoad = useRef(0)
  const groupType: GroupType = meeting ? meetingGroupType(meeting) : "WG"
  const draft = drafts[task] ?? defaultDraft(task, groupType)
  const visibleTasks = AGENT_TASKS.filter((t) => groupType === "WG" || !NON_WG_HIDDEN_TASKS.includes(t))
  function edit(patch: Partial<Draft>) { setDrafts((all) => ({ ...all, [task]: { ...draft, ...patch } })) }
  const load = useCallback(async () => {
    const sequence = ++nextLoad.current
    const res = await api<Overview>(`/api/meetings/${meetingId}/agent-jobs`)
    if (sequence < appliedLoad.current) return
    appliedLoad.current = sequence
    if (res.ok) { setData(res.body); setError("") }
    else setError(res.error)
  }, [meetingId])
  const jobs = data?.jobs.filter((j) => j.task === task && j.generationMode !== "final") ?? []
  const latestJob = jobs[0]
  const pendingJob = jobs.find((j) => ACTIVE.includes(j.status))
  const observed = snapshot?.jobId === pendingJob?.id ? snapshot : null
  const activeJob = pendingJob && (!observed || ACTIVE.includes(observed.status)) ? pendingJob : undefined
  const progress = observed?.progress ?? activeJob?.progress
  const pendingJobId = pendingJob?.id
  useEffect(() => {
    if (!pendingJobId || showContributions) return
    const events = new EventSource(`/api/meetings/${meetingId}/agent-jobs/${pendingJobId}/events`)
    const refresh = () => { events.close(); void load() }
    const fallback = () => {
      setSnapshot((current) => current?.jobId === pendingJobId && ACTIVE.includes(current.status) ? null : current)
      refresh()
    }
    events.onmessage = ({ data }) => {
      try {
        const event = EventSchemas.parse(JSON.parse(data))
        if (event.type === EventType.STATE_SNAPSHOT) {
          const next = jobSnapshotSchema.parse(event.snapshot)
          if (next.jobId === pendingJobId) setSnapshot(next)
        } else if (event.type === EventType.RUN_ERROR && event.code === "stream_error") {
          fallback()
        } else if (event.type === EventType.RUN_FINISHED || event.type === EventType.RUN_ERROR) {
          refresh()
        }
      } catch (error) {
        console.error("[v0] Hermes 작업 이벤트 형식 오류:", error)
        fallback()
      }
    }
    events.onerror = fallback
    return () => events.close()
  }, [load, meetingId, pendingJobId, showContributions])
  useEffect(() => {
    const initial = setTimeout(() => void load(), 0)
    const timer = setInterval(() => void load(), 3000)
    return () => { clearTimeout(initial); clearInterval(timer) }
  }, [load])
  useEffect(() => {
    let active = true
    api<{ configured: boolean; worker: { running: boolean } }>("/api/hermes/status").then((res) => {
      if (active && res.ok) setConnection(!res.body.configured ? "Hermes 연결 설정이 필요합니다." : !res.body.worker.running ? "실행 worker가 꺼져 있습니다. 요청은 대기열에 보관됩니다." : "")
    })
    return () => { active = false }
  }, [])
  async function saveCallingNoticeFields(): Promise<boolean> {
    if (!meeting) return true
    const entries = Object.entries(cnPatch).filter(([k, v]) => v !== undefined && v !== (meeting[k as CallingNoticeFieldDef["key"]] ?? ""))
    if (entries.length === 0) return true
    const patchObj = Object.fromEntries(entries)
    const res = await api<{ meeting: Meeting }>(`/api/meetings/${meetingId}`, {
      method: "PUT",
      json: { ...meeting, ...patchObj, expectedVersion: meeting.version },
    })
    if (!res.ok) {
      setMessage(res.error)
      return false
    }
    onMeetingChange?.(res.body.meeting)
    setCnPatch({})
    setMessage("추가 입력한 회의 정보를 저장했습니다.")
    return true
  }
  async function upload(files: File[]) {
    if (!files.length || busy || uploading.current) return
    if (files.length > MAX_UPLOAD_FILES || files.length + draft.inputIds.length > 20) { setMessage("첨부 자료는 최대 20개까지 선택할 수 있습니다."); return }
    if (files.reduce((sum, file) => sum + file.size, 0) > MAX_UPLOAD_TOTAL_BYTES) { setMessage("한 번에 첨부할 파일의 총 크기는 50MB 이하여야 합니다."); return }
    for (const file of files) {
      if (!(INPUT_EXTS as readonly string[]).includes(file.name.split(".").pop()?.toLowerCase() ?? "")) { setMessage(`${file.name}: 지원하지 않는 파일 형식입니다.`); return }
      if (file.size === 0 || file.size > MAX_INPUT_BYTES) { setMessage(`${file.name}: 비어 있지 않은 10MB 이하 파일을 첨부하세요.`); return }
    }
    const target = task
    uploading.current = true
    setBusy(true)
    try {
      const form = new FormData()
      for (const file of Array.from(files)) form.append("files", file)
      const res = await api<{ inputs: MeetingInput[]; agendaSync?: { addedCount: number; updatedCount: number }; meeting?: Meeting }>(`/api/meetings/${meetingId}/inputs`, { form })
      if (res.ok) {
        if (res.body.meeting) onMeetingChange?.(res.body.meeting)
        setDrafts((all) => {
          const current = all[target] ?? defaultDraft(target, groupType)
          return { ...all, [target]: { ...current, inputIds: [...new Set([...current.inputIds, ...res.body.inputs.map((f) => f.id)])] } }
        })
        const addedAgenda = res.body.agendaSync?.addedCount ?? 0
        setMessage(
          addedAgenda > 0
            ? `파일을 첨부했습니다. (${res.body.inputs.length}개 · 기고서 ${addedAgenda}건을 Meeting Minutes 논의 기록에 등록)`
            : `파일을 첨부했습니다. (${res.body.inputs.length}개)`,
        )
        await load()
      } else setMessage(res.error)
    } finally { uploading.current = false; setBusy(false) }
  }
  async function uploadSource(slot: ListSlot | "recommendation", file: File | undefined) {
    if (!file || busy || uploading.current) return
    const extension = slot === "recommendation" ? "docx" : "csv"
    if (file.name.split(".").pop()?.toLowerCase() !== extension) { setMessage(`${file.name}: ${extension.toUpperCase()} 파일만 올릴 수 있습니다.`); return }
    if (file.size === 0 || file.size > MAX_INPUT_BYTES) { setMessage(`${file.name}: 비어 있지 않은 10MB 이하 파일을 올리세요.`); return }
    uploading.current = true
    setBusy(true)
    try {
      const form = new FormData()
      form.append("files", file)
      form.append("note", slot === "recommendation" ? RESOLUTION_RECOMMENDATION_NOTE : LIST_NOTES[slot])
      const res = await api<{ inputs: MeetingInput[]; meeting?: Meeting }>(`/api/meetings/${meetingId}/inputs`, { form })
      if (!res.ok) { setMessage(res.error); return }
      if (res.body.meeting) onMeetingChange?.(res.body.meeting)
      if (slot !== "recommendation") {
        const id = res.body.inputs[0]?.id
        setDrafts((all) => ({ ...all, final_agenda: { ...(all.final_agenda ?? defaultDraft("final_agenda", groupType)), [slot]: id } }))
      }
      setMessage(`${file.name}을(를) 올렸습니다.`)
      await load()
    } finally { uploading.current = false; setBusy(false) }
  }
  async function remove(kind: "inputs" | "artifacts", id: string, name: string) {
    if (!confirm(`${name}\n\n이 ${kind === "inputs" ? "첨부 파일" : "문서"}을 삭제할까요? 되돌릴 수 없습니다.`)) return
    setBusy(true)
    try {
      const res = await api(`/api/meetings/${meetingId}/${kind}/${id}`, { method: "DELETE" })
      if (!res.ok) { setMessage(res.error); return }
      setDrafts((all) => Object.fromEntries(Object.entries(all).map(([k, d]) => [k, d && { ...d, inputIds: d.inputIds.filter((i) => i !== id), wgListId: d.wgListId === id ? undefined : d.wgListId, scListId: d.scListId === id ? undefined : d.scListId }])))
      setMessage(`${name}을(를) 삭제했습니다.`)
      await load()
    } finally { setBusy(false) }
  }
  async function submit() {
    setBusy(true)
    try {
      if (task === "calling_notice") {
        const ok = await saveCallingNoticeFields()
        if (!ok) return
      }
      const noAttach = NO_ATTACHMENT_TASKS.includes(task)
      const res = await api<{ job: AgentJob; deduplicated: boolean }>(`/api/meetings/${meetingId}/agent-jobs`, {
        json: {
          task,
          generationMode: "draft",
          instruction: draft.prompt,
          inputIds: noAttach ? [] : task === "final_agenda" && groupType === "WG" ? [listIdFor("wgListId"), listIdFor("scListId")] : draft.inputIds.filter((id) => data?.inputs.some((f) => f.id === id)),
        },
      })
      if (res.ok) {
        setMessage(res.body.deduplicated ? "이미 요청한 작업을 표시합니다." : "문서 생성을 요청했습니다.")
        edit({ inputIds: [] })
        await load()
      } else setMessage(res.error)
    } finally { setBusy(false) }
  }
  async function action(job: AgentJob, name: "cancel" | "ack-unknown") {
    setBusy(true)
    try {
      const res = await api(`/api/meetings/${meetingId}/agent-jobs/${job.id}/${name}`, { json: {} })
      if (!res.ok) setMessage(res.error)
      await load()
    } finally { setBusy(false) }
  }
  const documents = data?.documents.filter((d) => d.task === task) ?? []
  const noAttachmentStage = NO_ATTACHMENT_TASKS.includes(task)
  const promptCollapsible = COLLAPSED_PROMPT_TASKS.includes(task)
  const promptVisible = !promptCollapsible || !!promptOpen[task]
  const listFile = (id?: string) => (id ? data?.inputs.find((f) => f.id === id) : undefined)
  /** 이번에 고른 목록 파일, 없으면 그 칸으로 마지막에 올린 파일(새로고침해도 유지). */
  const listIdFor = (slot: ListSlot) => listFile(draft[slot])?.id
    ?? data?.inputs.filter((f) => f.note === LIST_NOTES[slot]).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.id
  const listsMissing = task === "final_agenda" && groupType === "WG" && (!listIdFor("wgListId") || !listIdFor("scListId"))
  const attachedFiles = (data?.inputs ?? []).filter((f) => draft.inputIds.includes(f.id))
  const resolutionsSrcTask = groupType === "WG" ? "draft_recommendations" : "meeting_minutes"
  const resolutionsSrcLabel = groupType === "WG" ? "Recommendations" : "Meeting Minutes"
  const latestRecommendation = data?.documents.find((d) => d.task === resolutionsSrcTask)
  const uploadedRecommendation = groupType === "WG" ? data?.inputs.find((file) => file.note === RESOLUTION_RECOMMENDATION_NOTE) : undefined
  const recommendationMissing = task === "draft_resolutions" && !uploadedRecommendation && !latestRecommendation
  const applicableCnFields = meeting ? CALLING_NOTICE_FIELDS.filter((f) => !f.when || f.when(meeting)) : []
  const missingCnFields = meeting
    ? applicableCnFields.filter((f) => !(meeting[f.key] ?? "").trim())
    : []
  const visibleCnFields = showAllCnFields ? applicableCnFields : missingCnFields
  const hasUnsavedCnPatch =
    !!meeting &&
    Object.entries(cnPatch).some(([k, v]) => v !== undefined && v !== (meeting[k as CallingNoticeFieldDef["key"]] ?? ""))
  return (
    <div className="space-y-5">
      <nav aria-label="문서 단계" className="flex flex-wrap gap-2">{visibleTasks.flatMap((stage) => {
        const tab = <Button key={stage} variant={!showContributions && task === stage ? "default" : "outline"} aria-current={!showContributions && task === stage ? "page" : undefined} onClick={() => { setTask(stage); setShowContributions(false); setMessage("") }} disabled={busy}>{AGENT_TASK_LABELS[stage]}</Button>
        // Draft Agenda와 Final Agenda 사이: 기고서 접수 탭(문서 생성 없음)
        return stage === "final_agenda"
          ? [<Button key="contributions" variant={showContributions ? "default" : "outline"} aria-current={showContributions ? "page" : undefined} onClick={() => { setShowContributions(true); setMessage("") }} disabled={busy}>Input Contribution</Button>, tab]
          : [tab]
      })}</nav>
      {connection ? <p className="text-sm text-muted-foreground" role="status">{connection}</p> : null}
      {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
      {showContributions ? <InputContributions meetingId={meetingId} meeting={meeting} onMeetingChange={onMeetingChange} hasWorkItems={groupType === "WG"} /> : <>
      <section className="space-y-4 rounded-lg border p-4" aria-label="문서 생성">
        <h2 className="font-semibold">{AGENT_TASK_LABELS[task]} 작성</h2>
        <MeetingTemplateControls key={`${task}/${groupType}`} task={task} groupType={groupType} disabled={busy} />
        {task === "calling_notice" && meeting ? (
          <div className="space-y-3 rounded border bg-muted/20 p-3" data-testid="calling-notice-missing-fields">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-medium">
                  Calling Notice 회의 정보 확인 {missingCnFields.length > 0 ? `(미입력 ${missingCnFields.length}개)` : "(모두 입력됨)"}
                </h3>
                <p className="text-xs text-muted-foreground">
                  부족한 정보가 있으면 아래에 추가로 입력하세요.
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => setShowAllCnFields((v) => !v)}
              >
                {showAllCnFields ? "미입력 항목만 보기" : "전체 항목 보기"}
              </Button>
            </div>
            {visibleCnFields.length > 0 ? (
              <div className="grid gap-2.5 sm:grid-cols-2">
                {visibleCnFields.map((field) => {
                  const val = cnPatch[field.key] !== undefined ? cnPatch[field.key]! : (meeting[field.key] ?? "")
                  return (
                    <div key={field.key} className="space-y-1">
                      <Label htmlFor={`cn-field-${field.key}`} className="text-xs">{field.label}</Label>
                      <Input
                        id={`cn-field-${field.key}`}
                        type={field.type ?? "text"}
                        placeholder={field.placeholder}
                        value={val}
                        disabled={busy}
                        onChange={(e) => setCnPatch((prev) => ({ ...prev, [field.key]: e.target.value }))}
                      />
                    </div>
                  )
                })}
              </div>
            ) : null}
            {hasUnsavedCnPatch ? (
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    setBusy(true)
                    void saveCallingNoticeFields().finally(() => setBusy(false))
                  }}
                >
                  회의 정보에 저장
                </Button>
                <span className="text-xs text-muted-foreground">문서 생성 버튼을 눌러도 자동 저장된 뒤 요청됩니다.</span>
              </div>
            ) : null}
          </div>
        ) : null}
        {task === "final_agenda" && groupType === "WG" ? (
          <div className="grid gap-3 sm:grid-cols-2" data-testid="final-agenda-lists">
            {LIST_SLOTS.map((slot) => {
              const file = listFile(listIdFor(slot.key))
              return (
                <div key={slot.key} className="space-y-2 rounded-lg border p-3">
                  <Label htmlFor={`list-${slot.key}`}>{slot.label} <span className="text-red-600">*</span></Label>
                  <p className="text-xs text-muted-foreground">{slot.hint}</p>
                  {file ? (
                    <div className="flex items-center gap-2 text-sm">
                      <a href={`/api/meetings/${meetingId}/inputs/${file.id}/download`} className="min-w-0 break-all underline">{file.originalName}</a>
                      <Button type="button" variant="ghost" size="icon" className="ml-auto h-7 w-7 shrink-0 text-muted-foreground hover:text-red-600" aria-label={`${slot.label} 파일 삭제`} title="파일 삭제" disabled={busy} onClick={() => void remove("inputs", file.id, file.originalName)}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
                    </div>
                  ) : <p className="text-sm text-amber-700">아직 올리지 않았습니다.</p>}
                  <Input id={`list-${slot.key}`} aria-label={slot.label} type="file" accept=".csv,text/csv" disabled={busy} onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ""; void uploadSource(slot.key, f) }} />
                </div>
              )
            })}
          </div>
        ) : null}
        {task === "meeting_minutes" ? (
          <WorkItemDecisions
            meetingId={meetingId}
            meeting={meeting}
            disabled={busy}
            onMeetingChange={onMeetingChange}
            hasWorkItems={groupType === "WG"}
          />
        ) : null}
        {task === "draft_resolutions" ? (
          <div className="space-y-3 rounded-lg border bg-muted/20 p-3 text-sm" data-testid="resolutions-source">
            {uploadedRecommendation ? (
              <div className="flex flex-wrap items-center gap-2">
                <span>사용할 수정본</span>
                <a href={`/api/meetings/${meetingId}/inputs/${uploadedRecommendation.id}/download`} className="min-w-0 break-all underline">{uploadedRecommendation.originalName}</a>
                <Button type="button" variant="ghost" size="icon" className="h-7 w-7 shrink-0 text-muted-foreground hover:text-red-600" aria-label="수정한 Recommendation 삭제" disabled={busy} onClick={() => void remove("inputs", uploadedRecommendation.id, uploadedRecommendation.originalName)}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
              </div>
            ) : latestRecommendation
              ? <p>자동 입력: <a href={download(meetingId, latestRecommendation.id)} className="break-all underline">{latestRecommendation.fileName}</a> <span className="text-muted-foreground">({formatLocalDateTime(latestRecommendation.createdAt)} {resolutionsSrcLabel})</span> — {groupType === "WG" ? "이 중 SC 결의가 필요한 권고만 선별합니다." : "회의록에서 SC에 제안할 결의만 고릅니다."}</p>
              : <p className="text-amber-700">{groupType === "WG" ? "수정한 Recommendation을 올리거나 Recommendations 탭에서 문서를 만드세요." : "먼저 Meeting Minutes 문서를 만드세요."}</p>}
            {groupType === "WG" ? (
              <div className="space-y-2">
                <Label htmlFor="resolution-recommendation">수정한 Recommendation (DOCX)</Label>
                <Input id="resolution-recommendation" type="file" accept=".docx" disabled={busy} onChange={(event) => {
                  const file = event.currentTarget.files?.[0]
                  event.currentTarget.value = ""
                  void uploadSource("recommendation", file)
                }} />
              </div>
            ) : null}
          </div>
        ) : null}
        {task === "draft_recommendations" ? (
          <p className="rounded-lg border bg-muted/20 p-3 text-sm text-muted-foreground" data-testid="recommendations-source">
            Meeting Minutes 탭의 결의 체크리스트(Work Item별 결정·그 밖의 기고서 결정·산출 문서·리에종·에디터·차기 일정 등)를 바탕으로 작성합니다.
          </p>
        ) : null}
        {!noAttachmentStage && !(task === "final_agenda" && groupType === "WG") ? (
          <div className="space-y-2">
            <Label htmlFor="meeting-files">파일 첨부</Label>
            <MeetingFileDropzone key={task} disabled={busy} onFiles={upload} />
            {attachedFiles.length ? <fieldset className="space-y-1"><legend className="text-sm text-muted-foreground">이번 요청에 첨부한 파일</legend>{attachedFiles.map((file) => <div key={file.id} className="flex items-center gap-2 text-sm">
              <a href={`/api/meetings/${meetingId}/inputs/${file.id}/download`} className="break-all underline">{file.originalName}</a>
              <Button type="button" variant="ghost" size="icon" className="ml-auto h-7 w-7 shrink-0 text-muted-foreground hover:text-red-600" aria-label={`${file.originalName} 삭제`} disabled={busy} onClick={(e) => { e.preventDefault(); void remove("inputs", file.id, file.originalName) }}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
            </div>)}</fieldset> : null}
          </div>
        ) : null}
        <div className="space-y-2">
          {promptCollapsible ? (
            <button
              type="button"
              className="flex items-center gap-1 text-sm font-medium"
              aria-expanded={promptVisible}
              aria-controls="document-prompt-panel"
              onClick={() => setPromptOpen((all) => ({ ...all, [task]: !promptVisible }))}
            >
              {promptVisible ? <ChevronDown className="h-4 w-4" aria-hidden="true" /> : <ChevronRight className="h-4 w-4" aria-hidden="true" />}
              프롬프트 {promptVisible ? "접기" : "펼쳐 보기"}
            </button>
          ) : null}
          <div id="document-prompt-panel" hidden={!promptVisible} className="space-y-2">
            <Label htmlFor="document-prompt" className={promptCollapsible ? "sr-only" : undefined}>프롬프트</Label>
            <Textarea id="document-prompt" rows={6} maxLength={12000} value={draft.prompt} disabled={busy} onChange={(e) => edit({ prompt: e.target.value })} placeholder="첨부 자료로 어떤 문서를 만들지 알려주세요." />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => void submit()} disabled={busy || generationBlocked || !data || !draft.prompt.trim() || listsMissing || recommendationMissing}>문서 생성</Button>
          {activeJob ? (
            <Button variant="outline" size="sm" disabled={busy || activeJob.cancelRequested} onClick={() => void action(activeJob, "cancel")}>
              {activeJob.cancelRequested ? "취소 요청됨" : "취소"}
            </Button>
          ) : null}
          {latestJob?.status === "unknown_execution" && !latestJob.unknownReviewedAt ? (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void action(latestJob, "ack-unknown")}>
              실행 상태 확인함
            </Button>
          ) : null}
        </div>
        {listsMissing ? <p className="text-sm text-amber-700">WG 문서 목록과 SC 문서 목록 CSV를 모두 올려야 문서를 만들 수 있습니다.</p> : null}
        {activeJob && progress ? (
          <JobProgressView progress={progress} startedAt={observed?.startedAt ?? activeJob.startedAt} createdAt={activeJob.createdAt} active={true} />
        ) : null}
        {!activeJob && latestJob?.error ? <p className="whitespace-pre-line text-sm text-red-600">{latestJob.error}</p> : null}
        {generationBlocked ? <p className="text-sm text-amber-700">시간표 변경사항을 저장하거나 취소한 뒤 문서를 생성하세요.</p> : null}
        {message ? <p role="status" className="text-sm">{message}</p> : null}
      </section>
      <section className="space-y-3" aria-label="생성 문서">
        <h2 className="font-semibold">생성 문서</h2>
        {!documents.length ? <p className="text-sm text-muted-foreground">아직 생성된 문서가 없습니다.</p> : null}
        <ul className="space-y-2">{documents.map((file) => <li key={file.id} className="space-y-2 rounded border p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {file.generationMode === "final" ? <span className="text-muted-foreground">확정본</span> : null}
              <a href={download(meetingId, file.id)} className="break-all underline">{file.fileName}</a>
            </div>
            <div className="flex flex-wrap items-center gap-1 text-muted-foreground">
              <span>{formatLocalDateTime(file.createdAt)}</span>
              <Button type="button" variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground hover:text-red-600" aria-label={`${file.fileName} 삭제`} disabled={busy} onClick={() => void remove("artifacts", file.id, file.fileName)}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
            </div>
          </div>
          {file.checks.reviewItems?.length ? (
            <details open={file.id === documents[0]?.id} className="rounded bg-amber-50 p-2 text-amber-950 dark:bg-amber-950 dark:text-amber-100">
              <summary className="cursor-pointer">확인 필요 항목 ({file.checks.reviewItems.length}개)</summary>
              <ul className="mt-1 list-disc space-y-1 break-words pl-5">{file.checks.reviewItems.map((item) => <li key={item}>{item}</li>)}</ul>
            </details>
          ) : null}
        </li>)}</ul>
      </section>
      </>}
    </div>
  )
}
