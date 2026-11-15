"use client"

import { useState } from "react"
import type React from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { MeetingModelSelect } from "./meeting-model-select"
import { emptyMeetingInput, meetingGroupType, meetingInputSchema, type MeetingInput } from "@/lib/meeting-workflow/schemas"

type Props = { initial?: MeetingInput; submitLabel: string; onSubmit: (value: MeetingInput) => Promise<{ ok: boolean; error?: string }>; onCancel?: () => void; onDirtyChange?: (dirty: boolean) => void }
type Field = { key: Exclude<keyof MeetingInput, "agendaItems" | "timetable" | "mode" | "groupType" | "contributionNumbersLocked" | "outputNumbersLocked" | "meetingDecisions">; label: string; type?: string; placeholder?: string }
const SECTIONS: Array<{ title: string; fields: Field[] }> = [
  { title: "회의 정보", fields: [
    { key: "committee", label: "주관 조직·위원회", placeholder: "ISO/IEC JTC 1/SC 6" }, { key: "group", label: "그룹", placeholder: "WG 7, AG 6, AHG 4" }, { key: "meetingType", label: "회의 종류", placeholder: "정기회의, 중간회의 등" },
    { key: "startDate", label: "시작일", type: "date" }, { key: "endDate", label: "종료일", type: "date" }, { key: "timezone", label: "시간대", placeholder: "Asia/Seoul" },
    { key: "startTime", label: "시작 시간", type: "time" }, { key: "endTime", label: "종료 시간", type: "time" },
  ] },
  { title: "장소·온라인 접속", fields: [
    { key: "country", label: "국가" }, { key: "city", label: "도시" }, { key: "venue", label: "회의장" }, { key: "venueAddress", label: "회의장 주소" },
    { key: "zoomUrl", label: "Zoom·온라인 회의 링크", type: "url", placeholder: "https://…" }, { key: "zoomInfo", label: "회의 ID·암호·접속 안내" },
  ] },
  { title: "담당자·기한·Calling Notice 정보", fields: [
    { key: "convenor", label: "의장·컨비너" }, { key: "convenorContact", label: "의장·컨비너 연락처" }, { key: "hostName", label: "주최 측 담당자" }, { key: "hostContact", label: "주최 측 연락처" },
    { key: "secretariatContact", label: "SC 간사(Secretariat) 이름·이메일", placeholder: "Ms. Se Jin Kim (sejin7120@tta.or.kr)" },
    { key: "docNumber", label: "문서번호 (선택, 미정 시 Nxxx)", placeholder: "N580" },
    { key: "authority", label: "승인 근거 결의안 (Calling Notice)", placeholder: "the Resolution 6.1.2 of JTC 1/SC 6 August 2025 meeting in Jeonju, Korea" },
    { key: "logisticsRef", label: "Practical information 참조 문서 (선택)", placeholder: "SC 6 N18900 - Practical information" },
    { key: "registrationDeadline", label: "참가 등록 마감", type: "date" },
    { key: "registrationUrl", label: "참가 등록 URL", type: "url", placeholder: "https://sd.iso.org/meetings/…" },
    { key: "contributionsDeadline", label: "기고서 제출 마감", type: "date" },
    { key: "nextPlenaryDate", label: "차기 SC 총회 날짜", type: "date" },
  ] },
]

export function MeetingForm({ initial, submitLabel, onSubmit, onCancel, onDirtyChange }: Props) {
  const [value, setStoredValue] = useState<MeetingInput>(() => initial ?? emptyMeetingInput())
  function setValue(next: MeetingInput) { setStoredValue(next); onDirtyChange?.(true) }
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const parsed = meetingInputSchema.safeParse(value)
    if (!parsed.success) { setError(parsed.error.issues[0].message); return }
    setBusy(true)
    try { const result = await onSubmit(parsed.data); if (!result.ok) setError(result.error ?? "저장하지 못했습니다") } finally { setBusy(false) }
  }
  return <form onSubmit={submit} className="space-y-5" data-testid="meeting-form">
    <p className="text-sm text-muted-foreground">회의명만 필수입니다. 입력한 정보는 문서를 만들 때 함께 전달됩니다.</p>
    <div className="space-y-2"><Label htmlFor="meeting-name">회의명</Label><Input id="meeting-name" value={value.name} maxLength={200} onChange={(e) => setValue({ ...value, name: e.target.value })} required /></div>
    <MeetingModelSelect
      model={value.model}
      provider={value.modelProvider}
      reasoningEffort={value.reasoningEffort}
      onChange={(model, modelProvider) => setValue({ ...value, model, modelProvider })}
      onReasoningChange={(reasoningEffort) => setValue({ ...value, reasoningEffort })}
    />
    {SECTIONS.map((section) => <fieldset key={section.title} className="space-y-3 rounded border p-3">
      <legend className="px-1 text-sm font-medium">{section.title}</legend>
      <div className="grid gap-3 sm:grid-cols-2">{section.fields.map((field) => <div key={field.key} className="space-y-1">
        <Label htmlFor={`meeting-${field.key}`}>{field.label}</Label>
        <Input id={`meeting-${field.key}`} type={field.type ?? "text"} placeholder={field.placeholder} value={value[field.key]} onChange={(e) => setValue({ ...value, [field.key]: e.target.value })} />
      </div>)}</div>
      {section.title === "회의 정보" ? <div className="space-y-1"><Label htmlFor="meeting-group-type">그룹 종류</Label><select id="meeting-group-type" className="h-9 w-full rounded border bg-background px-2 text-sm" value={value.groupType || meetingGroupType(value)} onChange={(e) => setValue({ ...value, groupType: e.target.value as MeetingInput["groupType"] })}>
        <option value="WG">WG (작업반)</option><option value="AG">AG (자문그룹)</option><option value="AHG">AHG (임시그룹)</option>
      </select><p className="text-xs text-muted-foreground">문서 템플릿은 그룹 종류별로 따로 씁니다.</p></div> : null}
      {section.title === "장소·온라인 접속" ? <div className="space-y-1"><Label htmlFor="meeting-mode">개최 방식</Label><select id="meeting-mode" className="h-9 w-full rounded border bg-background px-2 text-sm" value={value.mode} onChange={(e) => setValue({ ...value, mode: e.target.value as MeetingInput["mode"] })}>
        <option value="">미정</option><option value="in_person">대면</option><option value="virtual">온라인</option><option value="hybrid">하이브리드</option>
      </select></div> : null}
    </fieldset>)}
    <div className="space-y-2"><Label htmlFor="meeting-purpose">회의 목적·주요 주제</Label><Textarea id="meeting-purpose" rows={3} value={value.purpose} onChange={(e) => setValue({ ...value, purpose: e.target.value })} /></div>
    <div className="space-y-2"><Label htmlFor="meeting-notes">회의 메모 (선택)</Label><Textarea id="meeting-notes" maxLength={12000} rows={3} value={value.notes} onChange={(e) => setValue({ ...value, notes: e.target.value })} placeholder="추가 정보와 문서 작성 지시" /></div>
    {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
    <div className="flex gap-2"><Button type="submit" disabled={busy}>{busy ? "저장 중…" : submitLabel}</Button>{onCancel ? <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>취소</Button> : null}</div>
  </form>
}
