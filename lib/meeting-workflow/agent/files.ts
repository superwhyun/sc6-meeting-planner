import { existsSync, mkdirSync, readdirSync } from "node:fs"
import path from "node:path"

import { dataDir } from "../db.ts"
import { safeJoin, UnsafePathError } from "../storage.ts"
import { inspectZipEntries, XlsxError } from "../xlsx.ts"

/**
 * 입력 파일 검사(인프라 책임) — 해석은 하지 않는다. Hermes가 전달받은 경로의 파일을 직접 읽는다.
 */

import { INPUT_EXTS, MAX_INPUT_BYTES, type InputExt } from "../file-limits.ts"
export { INPUT_EXTS, MAX_INPUT_BYTES, type InputExt } from "../file-limits.ts"

export class InputFileError extends Error {}

export function checkInputFile(name: string, bytes: Uint8Array, maxBytes = MAX_INPUT_BYTES, allowedExts: readonly string[] = INPUT_EXTS): InputExt {
  const ext = (name.split(".").pop() ?? "").toLowerCase()
  if (!allowedExts.includes(ext)) throw new InputFileError(`허용되지 않는 파일 형식입니다 (${allowedExts.join(", ")})`)
  if (bytes.length === 0) throw new InputFileError("빈 파일입니다")
  if (bytes.length > maxBytes) throw new InputFileError(`파일이 너무 큽니다 (최대 ${maxBytes / 1024 / 1024}MB)`)
  if (ext === "xlsx" || ext === "docx" || ext === "pptx") {
    let entries
    try {
      entries = inspectZipEntries(bytes)
    } catch (e) {
      throw new InputFileError(e instanceof XlsxError ? `파일 거부: ${e.message}` : "손상된 파일입니다")
    }
    if (entries.some((e) => /vbaProject\.bin$/i.test(e.name))) throw new InputFileError("매크로가 포함된 파일은 받을 수 없습니다")
    const marker = ext === "xlsx" ? "xl/workbook.xml" : ext === "pptx" ? "ppt/presentation.xml" : "word/document.xml"
    if (!entries.some((e) => e.name === marker)) throw new InputFileError(`.${ext} 파일 구조가 아닙니다`)
  } else if (ext === "pdf") {
    if (Buffer.from(bytes.subarray(0, 5)).toString("latin1") !== "%PDF-") throw new InputFileError("PDF 형식이 아닙니다")
  } else {
    if (bytes.includes(0)) throw new InputFileError("텍스트 파일에 이진 데이터가 있습니다")
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    } catch {
      throw new InputFileError("UTF-8 텍스트가 아닙니다")
    }
  }
  return ext as InputExt
}

// ---------------------------------------------------------------- 결과 폴더 (Hermes가 DOCX를 저장하는 곳)

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function exchangeRoot(): string {
  return process.env.MEETING_WORKFLOW_EXCHANGE_DIR ? path.resolve(process.env.MEETING_WORKFLOW_EXCHANGE_DIR) : path.join(dataDir(), "exchange")
}

export function jobDir(root: string, jobId: string): string {
  if (!UUID_RE.test(jobId)) throw new UnsafePathError("잘못된 job id")
  return safeJoin(root, jobId)
}

/** 작업별 결과 폴더(<exchange>/<jobId>/outputs)를 만들고 절대경로를 돌려준다. */
export function outputDir(jobId: string): string {
  const dir = path.join(jobDir(exchangeRoot(), jobId), "outputs")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}

export function listOutputs(root: string, jobId: string): string[] {
  const dir = path.join(jobDir(root, jobId), "outputs")
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((f) => /^[^/\\]{1,150}\.docx$/i.test(f) && !f.startsWith("~$") && !f.startsWith(".")).sort()
}
