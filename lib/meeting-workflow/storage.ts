import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import path from "node:path"

import { dataDir } from "./db.ts"

/**
 * 파일 저장소. 저장 경로는 서버가 만든 UUID와 고정 하위 디렉터리로만 구성한다.
 * 사용자가 보낸 파일명은 DB 표시용으로만 저장하고 경로에는 절대 쓰지 않는다.
 */

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

export class UnsafePathError extends Error {}

export function safeJoin(root: string, ...segments: string[]): string {
  for (const s of segments) {
    if (!SAFE_SEGMENT.test(s) || s.includes("..")) throw new UnsafePathError(`허용되지 않는 경로 조각: ${JSON.stringify(s)}`)
  }
  const resolvedRoot = path.resolve(root)
  const full = path.resolve(resolvedRoot, ...segments)
  if (!full.startsWith(resolvedRoot + path.sep)) throw new UnsafePathError("저장소 밖 경로입니다")
  return full
}

/** DB에 저장된 상대경로를 저장소 루트 안의 절대경로로 되돌린다(조작된 값 거부). */
export function resolveStored(relPath: string): string {
  const segments = relPath.split("/")
  return safeJoin(dataDir(), ...segments)
}

/** 새 파일만 쓴다(기존 파일 덮어쓰기 금지). 임시파일 → rename. */
export function writeNewFile(relSegments: string[], bytes: Uint8Array): string {
  const full = safeJoin(dataDir(), ...relSegments)
  mkdirSync(path.dirname(full), { recursive: true, mode: 0o700 })
  const tmp = `${full}.tmp-${process.pid}`
  writeFileSync(tmp, bytes, { flag: "wx", mode: 0o600 })
  try {
    writeFileSync(full, new Uint8Array(0), { flag: "wx", mode: 0o600 })
  } catch (e) {
    throw new Error(`이미 존재하는 파일은 덮어쓰지 않습니다: ${relSegments.join("/")}`, { cause: e })
  }
  renameSync(tmp, full)
  return relSegments.join("/")
}

/** 내용 주소(sha256) 기반 파일: 이미 있으면 그대로 둔다. */
export function writeContentAddressed(relSegments: string[], bytes: Uint8Array): string {
  try {
    return writeNewFile(relSegments, bytes)
  } catch (e) {
    const existing = readFileSync(safeJoin(dataDir(), ...relSegments))
    if (Buffer.compare(existing, Buffer.from(bytes)) === 0) return relSegments.join("/")
    throw e
  }
}

export function readStored(relPath: string): Buffer {
  return readFileSync(resolveStored(relPath))
}

/** 표시용 원본 파일명: 디렉터리·제어문자 제거, 길이 제한. */
export function displayFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? ""
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200)
  return cleaned || "upload.xlsx"
}

/** Content-Disposition: ASCII fallback + RFC 5987 filename*. */
export function contentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^A-Za-z0-9._ -]/g, "_")
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`
}
