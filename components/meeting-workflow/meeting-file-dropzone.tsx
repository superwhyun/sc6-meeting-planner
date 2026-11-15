"use client"

import { useRef, useState } from "react"
import type React from "react"

import { Button } from "@/components/ui/button"
import { INPUT_EXTS, MAX_UPLOAD_FILES } from "@/lib/meeting-workflow/file-limits"
import { cn } from "@/lib/utils"
import { Upload } from "lucide-react"

export function MeetingFileDropzone({ disabled, onFiles }: { disabled: boolean; onFiles: (files: File[]) => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null)
  const depth = useRef(0)
  const [dragging, setDragging] = useState(false)
  function enter(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault()
    if (disabled || !Array.from(e.dataTransfer.types).includes("Files")) return
    depth.current += 1
    setDragging(true)
  }
  function leave(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault()
    depth.current = Math.max(0, depth.current - 1)
    if (!depth.current) setDragging(false)
  }
  function drop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault()
    e.stopPropagation()
    depth.current = 0
    setDragging(false)
    if (!disabled) void onFiles(Array.from(e.dataTransfer.files))
  }
  return <div role="group" aria-label="파일 끌어놓기" data-drag-active={dragging && !disabled} onDragEnter={enter} onDragLeave={leave} onDrop={drop} onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = disabled ? "none" : "copy" }} className={cn("flex flex-col items-center gap-2 rounded-xl border-2 border-dashed px-4 py-6 text-center transition-colors", disabled ? "border-border bg-muted/30 opacity-60" : dragging ? "border-blue-500 bg-blue-50 dark:bg-blue-950/20" : "border-border hover:border-blue-400 hover:bg-muted/30")}>
    <Upload className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
    <p className="text-sm font-medium">{disabled ? "파일 첨부 처리 중…" : dragging ? "여기에 파일을 놓으세요" : "파일을 여기로 끌어다 놓으세요"}</p>
    <p className="text-xs text-muted-foreground">여러 문서를 한 번에 첨부할 수 있습니다.</p>
    <Button type="button" variant="outline" disabled={disabled} onClick={() => input.current?.click()}>파일 선택</Button>
    <input ref={input} id="meeting-files" aria-label="파일 첨부" className="sr-only" type="file" multiple accept={INPUT_EXTS.map((ext) => `.${ext}`).join(",")} disabled={disabled} onChange={(e) => { const files = Array.from(e.currentTarget.files ?? []); e.currentTarget.value = ""; void onFiles(files) }} />
    <p className="text-xs text-muted-foreground">{INPUT_EXTS.join(" · ").toUpperCase()} · 최대 {MAX_UPLOAD_FILES}개 · 파일당 10MB · 합계 50MB</p>
  </div>
}
