import { readFileSync } from "node:fs"
import path from "node:path"

import { sha256 } from "./template.ts"

/** Hermes가 filldoc으로 채울 수 있는 등록 템플릿 목록. checksum이 맞지 않는 템플릿은 사용 불가로 표시한다. */

export const REGISTRY_REL = "template/meeting-workflow/registry.json"

export type TemplateRegistryEntry = {
  id: string
  docType: "calling_notice" | "draft_agenda" | "final_agenda" | "draft_recommendations" | "draft_resolutions" | "meeting_minutes"
  file: string
  sha256: string
  status: "local_copy" | "derived_from_user_sample" | "workflow_copy" | "proposed_requires_user_review"
  source: { file: string; sha256: string }
  transforms: string[]
  description: string
  placeholders: string[]
  linkifyStyle?: string
  /** 렌더 후 첫 행에 이 제목이 있는 열의 연속된 같은 값을 세로 병합(예: 시간표 Date). */
  mergeColumnHeader?: string
}

export type TemplateRegistry = { version: 1; generatedAt: string; templates: TemplateRegistryEntry[] }

export function loadRegistry(repoRoot: string): TemplateRegistry {
  return JSON.parse(readFileSync(path.join(repoRoot, REGISTRY_REL), "utf8")) as TemplateRegistry
}

export type VerifiedTemplate = TemplateRegistryEntry & { absPath: string; ok: boolean; problem?: string }

export function verifiedTemplates(repoRoot: string): VerifiedTemplate[] {
  return loadRegistry(repoRoot).templates.map((t) => {
    const absPath = path.join(repoRoot, t.file)
    try {
      const actual = sha256(new Uint8Array(readFileSync(absPath)))
      return actual === t.sha256 ? { ...t, absPath, ok: true } : { ...t, absPath, ok: false, problem: "checksum mismatch (template changed after registration)" }
    } catch {
      return { ...t, absPath, ok: false, problem: "template file missing" }
    }
  })
}
