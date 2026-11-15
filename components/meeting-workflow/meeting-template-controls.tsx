"use client"

import { useCallback, useEffect, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import type { AgentTask } from "@/lib/meeting-workflow/agent/prompt"
import type { GroupType } from "@/lib/meeting-workflow/schemas"
import { formatLocalDateTime } from "@/lib/meeting-workflow/format"
import { Download, Upload } from "lucide-react"
import { api } from "./api"

type Template = { task: AgentTask; id: string; groupType: GroupType; fileName: string; sha256: string; uploadedAt?: string; ok: boolean; problem?: string }
type Replaced = { template: Template }

/** 단계 지정 템플릿(그룹 종류 WG/AG/AHG별): 내려받기 → Word에서 편집 → 올려서 교체. */
export function MeetingTemplateControls({ task, groupType, disabled }: { task: AgentTask; groupType: GroupType; disabled: boolean }) {
  const g = groupType
  const q = `?type=${g}`
  const input = useRef<HTMLInputElement>(null)
  const [template, setTemplate] = useState<Template | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState("")
  const load = useCallback(async () => {
    const res = await api<{ template: Template }>(`/api/meeting-templates/${task}${q}`)
    if (res.ok) setTemplate(res.body.template)
    else setMessage(res.error)
  }, [task, q])
  useEffect(() => {
    const initial = setTimeout(() => void load(), 0)
    return () => clearTimeout(initial)
  }, [load])
  async function replace(file: File | undefined) {
    if (!file) return
    if (!file.name.toLowerCase().endsWith(".docx")) { setMessage("템플릿은 .docx 파일만 올릴 수 있습니다."); return }
    setBusy(true)
    try {
      const form = new FormData()
      form.append("file", file)
      const res = await api<Replaced>(`/api/meeting-templates/${task}${q}`, { form })
      if (!res.ok) { setMessage(res.error); return }
      setTemplate(res.body.template)
      setMessage(`${g} 템플릿을 교체했습니다.`)
    } finally { setBusy(false) }
  }

  const off = disabled || busy
  return <div className="space-y-2 rounded-md border border-dashed p-3" aria-label="지정 템플릿" role="group">
    <p className="break-all text-sm text-muted-foreground">
      {g} 템플릿: <span data-testid="template-name" className="text-foreground">{template ? template.fileName || "없음" : "…"}</span>
      {template?.uploadedAt ? <span className="ml-1">({formatLocalDateTime(template.uploadedAt)} 교체)</span> : null}
    </p>
    {template && !template.ok ? <p role="alert" className="text-sm text-red-600">{template.problem ?? "사용할 수 없는 템플릿입니다."}</p> : null}
    <div className="flex flex-wrap gap-2">
      {template?.ok ? <Button asChild variant="outline" size="sm"><a href={`/api/meeting-templates/${task}/download${q}`} download><Download className="mr-1 h-4 w-4" aria-hidden="true" />템플릿 다운로드</a></Button>
        : <Button type="button" variant="outline" size="sm" disabled><Download className="mr-1 h-4 w-4" aria-hidden="true" />템플릿 다운로드</Button>}
      <Button type="button" variant="outline" size="sm" disabled={off} onClick={() => input.current?.click()}><Upload className="mr-1 h-4 w-4" aria-hidden="true" />{template?.fileName ? `${g} 템플릿 교체` : `${g} 템플릿 올리기`}</Button>
      <input ref={input} aria-label="템플릿 파일" className="sr-only" type="file" accept=".docx" disabled={off} onChange={(e) => { const file = e.currentTarget.files?.[0]; e.currentTarget.value = ""; void replace(file) }} />
    </div>
    <p className="text-xs text-muted-foreground">다운로드한 DOCX를 Word에서 편집한 뒤 올리면 교체됩니다. {"{{...}}"} 자리표시자는 유지하세요. {`${g} 회의에만 적용됩니다(다른 그룹 종류는 각자 템플릿을 씁니다).`}</p>
    {message ? <p role="status" className="text-sm">{message}</p> : null}
  </div>
}
