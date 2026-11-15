"use client"

import Link from "next/link"
import { useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import { meetingGroupType, type Meeting } from "@/lib/meeting-workflow/schemas"
import { HermesWorkspace } from "./hermes-workspace"
import { api } from "./api"
import { MeetingForm } from "./meeting-form"
import { MeetingScheduleEditor } from "./meeting-schedule"
import { MeetingWorkItems } from "./meeting-work-items"

export function MeetingDetail({ meetingId }: { meetingId: string }) {
  const [meeting, setMeeting] = useState<Meeting | null>(null)
  const [error, setError] = useState("")
  const [editing, setEditing] = useState<"details" | null>(null)
  const [infoTab, setInfoTab] = useState<"details" | "schedule" | "work_items">("details")
  const [detailsDirty, setDetailsDirty] = useState(false)
  const [scheduleDirty, setScheduleDirty] = useState(false)
  const [notice, setNotice] = useState("")
  useEffect(() => {
    let active = true
    api<{ meeting: Meeting }>(`/api/meetings/${meetingId}`).then((res) => {
      if (!active) return
      if (res.ok) setMeeting(res.body.meeting)
      else setError(res.error)
    })
    return () => { active = false }
  }, [meetingId])
  if (error) return <main className="p-8" role="alert">{error}</main>
  if (!meeting) return <main className="p-8">불러오는 중…</main>
  async function save(value: unknown) {
    const res = await api<{ meeting: Meeting }>(`/api/meetings/${meetingId}`, { method: "PUT", json: { meeting: value, version: meeting!.version } })
    if (!res.ok) return res
    setMeeting(res.body.meeting)
    setEditing(null)
    setScheduleDirty(false)
    setDetailsDirty(false)
    setNotice("저장했습니다.")
    return { ok: true as const }
  }
  return <main className="mx-auto max-w-5xl space-y-6 p-4 md:p-8">
    <Link href="/meetings" className="text-sm underline">회의 목록</Link>
    <header className="flex items-start justify-between gap-3">
      <div className="min-w-0"><h1 className="break-words text-2xl font-bold" data-testid="meeting-title">{meeting.name}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{[meeting.committee, meeting.group, meeting.meetingType].filter(Boolean).join(" · ")}</p>
        {meeting.startDate || meeting.endDate ? <p className="text-sm text-muted-foreground">{[meeting.startDate, meeting.startTime].filter(Boolean).join(" ")}{meeting.endDate || meeting.endTime ? ` ~ ${[meeting.endDate, meeting.endTime].filter(Boolean).join(" ")}` : ""} {meeting.timezone}</p> : null}
        <p className="break-all text-sm text-muted-foreground">모델: {meeting.model ? `${meeting.modelProvider} / ${meeting.model}` : "Hermes 기본 모델"}{meeting.reasoningEffort ? ` · Reasoning: ${meeting.reasoningEffort}` : ""}</p>
        <p className="text-sm text-muted-foreground">{[meeting.country, meeting.city, meeting.venue, meeting.venueAddress].filter(Boolean).join(" · ")}</p>
        {meeting.notes ? <p className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">{meeting.notes}</p> : null}</div>
      {!editing ? <Button variant="outline" onClick={() => { setEditing("details"); setInfoTab("details"); setNotice("") }}>회의 정보</Button> : null}
    </header>
    {editing === "details" ? <section className="min-w-0 space-y-4 rounded-lg border p-4" aria-label="회의 정보">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <nav className="flex flex-wrap gap-2" aria-label="회의 정보 메뉴">
          <Button variant={infoTab === "details" ? "default" : "outline"} disabled={scheduleDirty} onClick={() => setInfoTab("details")}>기본 정보</Button>
          <Button variant={infoTab === "schedule" ? "default" : "outline"} disabled={detailsDirty || !meeting.startDate} onClick={() => setInfoTab("schedule")}>시간표·Zoom</Button>
          {meetingGroupType(meeting) === "WG" ? (
            <Button variant={infoTab === "work_items" ? "default" : "outline"} disabled={detailsDirty || scheduleDirty} onClick={() => setInfoTab("work_items")}>Work Items</Button>
          ) : null}
        </nav>
        <Button variant="ghost" disabled={detailsDirty || scheduleDirty} onClick={() => setEditing(null)}>닫기</Button>
      </div>
      {!meeting.startDate && infoTab !== "work_items" ? <p className="text-sm text-muted-foreground">기본 정보에 시작일을 저장하면 시간표를 편집할 수 있습니다.</p> : null}
      {infoTab === "details" ? (
        <MeetingForm initial={meeting} submitLabel="저장" onDirtyChange={setDetailsDirty} onCancel={() => { setDetailsDirty(false); setEditing(null) }} onSubmit={save} />
      ) : infoTab === "schedule" ? (
        <MeetingScheduleEditor key={meeting.version} meeting={meeting} onSubmit={save} onDirtyChange={(dirty) => { setScheduleDirty(dirty); if (dirty) setNotice("") }} />
      ) : (
        <MeetingWorkItems meeting={meeting} onMeetingChange={setMeeting} />
      )}
      {detailsDirty || scheduleDirty ? <p className="text-xs text-muted-foreground">다른 메뉴로 이동하려면 변경사항을 저장하거나 취소하세요.</p> : null}
    </section> : null}
    {notice ? <p role="status" className="text-sm text-green-700">{notice}</p> : null}
    <div hidden={editing !== null} className="min-w-0 space-y-6">
      <HermesWorkspace meetingId={meetingId} meeting={meeting} generationBlocked={scheduleDirty} onMeetingChange={setMeeting} />
    </div>
  </main>
}
