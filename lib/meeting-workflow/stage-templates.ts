import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import path from "node:path"

import { checkInputFile, InputFileError } from "./agent/files.ts"
import { AGENT_TASKS, STAGE_TEMPLATES, type AgentTask } from "./agent/prompt.ts"
import { dataDir } from "./db.ts"
import { WorkflowError } from "./service.ts"
import { displayFileName, safeJoin, writeContentAddressed } from "./storage.ts"
import { sha256 } from "./template.ts"
import { verifiedTemplates } from "./template-registry.ts"
import { GROUP_TYPES, type GroupType } from "./schemas.ts"

/**
 * 단계별 지정 템플릿 관리.
 * 새 템플릿을 올리면 <dataDir>/templates/<templateId>/ 에 내용 주소 파일과 current.json을 저장해
 * 해당 단계의 템플릿을 즉시 교체한다. 교체된 템플릿은 모든 회의에 적용되며, Hermes에는 요청 시점의 경로를 전달한다.
 */

export const MAX_TEMPLATE_BYTES = 10 * 1024 * 1024

type StoredTemplate = { file: string; sha256: string; originalName: string; size: number; uploadedAt: string; placeholders?: string[] }

export type StageTemplate = {
  task: AgentTask
  id: string
  fileName: string
  absPath: string
  sha256: string
  uploadedAt?: string
  ok: boolean
  problem?: string
  groupType: GroupType
}

export function parseTask(value: string): AgentTask {
  if (!(AGENT_TASKS as readonly string[]).includes(value)) throw new WorkflowError(404, "알 수 없는 문서 단계입니다")
  return value as AgentTask
}

const repoRoot = () => process.cwd()
const typeDir = (type: GroupType) => type.toLowerCase()
/** 그룹 종류별 현재 템플릿 기록. legacy=true면 종류 구분 전에 올린 템플릿(WG에서만 이어서 사용). */
const currentPath = (id: string, type: GroupType | null) =>
  type ? safeJoin(dataDir(), "templates", id, "types", typeDir(type), "current.json") : safeJoin(dataDir(), "templates", id, "current.json")

export function parseGroupType(value: string | null | undefined): GroupType {
  const v = (value ?? "").trim().toUpperCase()
  if (!(GROUP_TYPES as readonly string[]).includes(v)) throw new WorkflowError(400, "그룹 종류(WG, AG, AHG)를 지정하세요")
  return v as GroupType
}

function readStoredTemplate(id: string, type: GroupType | null): StoredTemplate | null {
  try {
    return JSON.parse(readFileSync(currentPath(id, type), "utf8")) as StoredTemplate
  } catch {
    return null
  }
}

/**
 * 그룹 종류별 단계 템플릿. 공용 템플릿은 없다.
 * - WG: 올린 WG 템플릿 → (종류 구분 전에 올린 템플릿) → 저장소 기본(SC 6/WG 7) 템플릿
 * - AG, AHG: 그 종류로 올린 템플릿만 사용. 없으면 사용할 수 없음.
 */
export function stageTemplate(task: AgentTask, type: GroupType = "WG"): StageTemplate {
  const designated = STAGE_TEMPLATES[task]
  const stored = readStoredTemplate(designated.id, type) ?? (type === "WG" ? readStoredTemplate(designated.id, null) : null)
  if (stored) {
    const absPath = safeJoin(dataDir(), ...stored.file.split("/"))
    try {
      const ok = sha256(new Uint8Array(readFileSync(absPath))) === stored.sha256
      return { task, id: designated.id, groupType: type, fileName: stored.originalName, absPath, sha256: stored.sha256, uploadedAt: stored.uploadedAt, ok, problem: ok ? undefined : "지정 템플릿 파일이 변경되었습니다" }
    } catch {
      return { task, id: designated.id, groupType: type, fileName: stored.originalName, absPath, sha256: stored.sha256, uploadedAt: stored.uploadedAt, ok: false, problem: "지정 템플릿 파일이 없습니다" }
    }
  }
  if (type !== "WG") return { task, id: designated.id, groupType: type, fileName: "", absPath: "", sha256: "", ok: false, problem: `${type} 템플릿이 없습니다. ${type} 회의용 템플릿을 올려 주세요.` }
  const base = verifiedTemplates(repoRoot()).find((t) => t.id === designated.id)
  if (!base) return { task, id: designated.id, groupType: type, fileName: designated.fileName, absPath: "", sha256: "", ok: false, problem: "등록되지 않은 템플릿입니다" }
  return { task, id: base.id, groupType: type, fileName: designated.fileName, absPath: base.absPath, sha256: base.sha256, ok: base.ok, problem: base.problem }
}

export const listStageTemplates = (type: GroupType = "WG") => AGENT_TASKS.map((task) => stageTemplate(task, type))

export type ReplaceResult = { template: StageTemplate }

/** 템플릿 교체: docx 파일 형식/zip 구조만 확인하고 그대로 저장 후 current.json을 갱신한다. (템플릿 파싱은 하지 않음) */
export async function replaceStageTemplate(task: AgentTask, name: string, bytes: Uint8Array, type: GroupType = "WG"): Promise<ReplaceResult> {
  const id = STAGE_TEMPLATES[task].id
  const originalName = displayFileName(name)
  if (!originalName.toLowerCase().endsWith(".docx")) throw new WorkflowError(400, "템플릿은 .docx 파일만 올릴 수 있습니다")
  if (bytes.length > MAX_TEMPLATE_BYTES) throw new WorkflowError(413, "템플릿은 최대 10MB까지 올릴 수 있습니다")
  try {
    checkInputFile(originalName, bytes)
  } catch (error) {
    if (error instanceof InputFileError) throw new WorkflowError(400, error.message)
    throw error
  }
  const hash = sha256(bytes)
  const file = writeContentAddressed(["templates", id, `${hash}.docx`], bytes)
  const next: StoredTemplate = { file, sha256: hash, originalName, size: bytes.length, uploadedAt: new Date().toISOString() }
  const target = currentPath(id, type)
  mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 })
  renameSync(tmp, target)
  return { template: stageTemplate(task, type) }
}
