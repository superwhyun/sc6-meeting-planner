"use client"

import Link from "next/link"
import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { Trash2 } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import type { Meeting } from "@/lib/meeting-workflow/schemas"
import { api } from "./api"
import { MeetingForm } from "./meeting-form"

export function MeetingsList() {
  const router = useRouter()
  const [meetings, setMeetings] = useState<Meeting[] | null>(null)
  const [error, setError] = useState("")
  const [creating, setCreating] = useState(false)
  const [query, setQuery] = useState("")
  useEffect(() => {
    let active = true
    api<{ meetings: Meeting[] }>("/api/meetings").then((res) => {
      if (!active) return
      if (res.ok) setMeetings(res.body.meetings)
      else setError(res.error)
    })
    return () => { active = false }
  }, [])
  const remove = async (m: Meeting) => {
    if (!confirm(`'${m.name}' 회의를 삭제할까요?\n첨부 파일, 요청 이력, 생성 문서도 모두 지워지며 되돌릴 수 없습니다.`)) return
    const res = await api(`/api/meetings/${m.id}`, { method: "DELETE" })
    if (!res.ok) {
      alert(res.error)
      return
    }
    setMeetings((prev) => (prev ?? []).filter((x) => x.id !== m.id))
  }
  const filtered = (meetings ?? []).filter((m) => `${m.name} ${m.notes ?? ""}`.toLowerCase().includes(query.toLowerCase()))
  return (
    <main className="mx-auto max-w-5xl space-y-6 p-4 md:p-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div><h1 className="text-2xl font-bold">회의 문서</h1><p className="text-sm text-muted-foreground">파일과 프롬프트를 보내 단계별 문서를 만드세요.</p></div>
        <Button onClick={() => setCreating(true)} disabled={creating}>새 회의</Button>
      </header>
      {creating ? <Card>
        <CardHeader><CardTitle>새 회의</CardTitle></CardHeader>
        <CardContent><MeetingForm submitLabel="회의 만들기" onCancel={() => setCreating(false)} onSubmit={async (value) => {
          const res = await api<{ meeting: Meeting }>("/api/meetings", { json: value })
          if (!res.ok) return res
          router.push(`/meetings/${res.body.meeting.id}`)
          return { ok: true }
        }} /></CardContent>
      </Card> : null}
      {/* Browser extensions can inject __gcruniqueid before React hydrates this input. */}
      <Input suppressHydrationWarning aria-label="회의 검색" placeholder="회의 검색" value={query} onChange={(e) => setQuery(e.target.value)} />
      {error ? <p role="alert" className="text-red-600">{error}</p> : null}
      {!meetings && !error ? <p>불러오는 중…</p> : null}
      {meetings && !filtered.length ? <p className="text-sm text-muted-foreground">등록된 회의가 없습니다.</p> : null}
      <ul className="space-y-3" data-testid="meeting-list">{filtered.map((m) => <li key={m.id} className="flex items-stretch gap-2">
        <Link href={`/meetings/${m.id}`} className="block min-w-0 flex-1 rounded-lg border p-4 hover:bg-muted/50">
          <div className="font-semibold">{m.name}</div>
          {m.notes ? <p className="mt-1 line-clamp-2 whitespace-pre-wrap text-sm text-muted-foreground">{m.notes}</p> : null}
        </Link>
        <Button variant="ghost" size="icon" className="h-auto self-stretch text-muted-foreground hover:text-red-600" aria-label={`${m.name} 회의 삭제`} title="회의 삭제" onClick={() => remove(m)}><Trash2 className="h-4 w-4" /></Button>
      </li>)}</ul>
    </main>
  )
}
