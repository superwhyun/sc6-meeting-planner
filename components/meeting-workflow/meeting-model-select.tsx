"use client"

import { useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import type { HermesModelCatalog } from "@/lib/meeting-workflow/agent/hermes"
import { REASONING_EFFORTS, REASONING_EFFORT_LABELS, type ReasoningEffort } from "@/lib/meeting-workflow/schemas"
import { api } from "./api"

type Props = {
  model: string
  provider: string
  reasoningEffort: ReasoningEffort
  onChange: (model: string, provider: string) => void
  onReasoningChange: (effort: ReasoningEffort) => void
}
export function MeetingModelSelect({ model, provider, reasoningEffort, onChange, onReasoningChange }: Props) {
  const [catalog, setCatalog] = useState<HermesModelCatalog | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  useEffect(() => {
    let active = true
    api<HermesModelCatalog>("/api/hermes/models").then((res) => {
      if (!active) return
      if (res.ok) { setCatalog(res.body); setError("") } else setError(res.error)
      setLoading(false)
    })
    return () => { active = false }
  }, [])
  async function refresh() {
    setLoading(true)
    const res = await api<HermesModelCatalog>("/api/hermes/models")
    if (res.ok) { setCatalog(res.body); setError("") } else setError(res.error)
    setLoading(false)
  }
  const selected = model && provider ? JSON.stringify([provider, model]) : ""
  const listed = catalog?.options.some((o) => o.model === model && o.provider === provider)
  return <div className="space-y-2 rounded border p-3">
    <div className="grid gap-3 sm:grid-cols-[1fr_200px]">
      <div className="space-y-2">
        <Label htmlFor="meeting-model">문서 생성 모델</Label>
        <select id="meeting-model" className="h-10 w-full rounded border bg-background px-2 text-sm" value={selected} onChange={(e) => {
          const [nextProvider, nextModel] = e.target.value ? JSON.parse(e.target.value) as [string, string] : ["", ""]
          onChange(nextModel, nextProvider)
        }}>
          <option value="">Hermes 기본 모델{catalog?.defaultModel ? ` (${catalog.defaultModel})` : ""}</option>
          {selected && !listed ? <option value={selected}>{provider} / {model} (저장된 선택)</option> : null}
          {catalog?.options.map((option) => <option key={JSON.stringify([option.provider, option.model])} value={JSON.stringify([option.provider, option.model])}>{option.label}</option>)}
        </select>
      </div>
      <div className="space-y-2">
        <Label htmlFor="meeting-reasoning-effort">Reasoning</Label>
        <select
          id="meeting-reasoning-effort"
          className="h-10 w-full rounded border bg-background px-2 text-sm"
          value={reasoningEffort}
          onChange={(e) => onReasoningChange(e.target.value as ReasoningEffort)}
        >
          {REASONING_EFFORTS.map((level) => (
            <option key={level || "default"} value={level}>{REASONING_EFFORT_LABELS[level]}</option>
          ))}
        </select>
      </div>
    </div>
    <div className="flex flex-wrap items-center gap-2"><span className="text-xs text-muted-foreground">이 회의의 문서 생성에 사용합니다. 개인 Hermes의 기본 설정은 변경하지 않습니다.</span><Button type="button" size="sm" variant="ghost" disabled={loading} onClick={() => void refresh()}>{loading ? "모델 목록 확인 중…" : "모델 목록 새로고침"}</Button></div>
    {error ? <p role="status" className="text-sm text-red-600">{error}</p> : null}
  </div>
}
