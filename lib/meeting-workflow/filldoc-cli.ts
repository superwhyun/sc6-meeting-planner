import { execFile } from "node:child_process"
import { writeFileSync } from "node:fs"
import path from "node:path"
import { promisify } from "node:util"

import { collapseDoubleBrackets, highlightMarkedSpans, linkifyDocNumbers, linkifyStyledRuns, type DocLinkEntry } from "./docx-links.ts"
import { mergeRepeatedColumn } from "./docx-merge.ts"

/** 이 저장소의 filldoc CLI 호출(템플릿 교체 검사, 테스트용 렌더). 문서 작성 자체는 Hermes가 filldoc 스킬로 한다. */

const run = promisify(execFile)

async function filldoc(repoRoot: string, name: "extract-doc" | "render-doc", args: string[]) {
  const cli = path.join(repoRoot, "apps", "cli", "dist", `${name}.js`)
  try {
    const { stdout } = await run(process.execPath, [cli, ...args], { cwd: repoRoot, timeout: 120_000, maxBuffer: 20 * 1024 * 1024 })
    return stdout
  } catch (e) {
    throw new Error(((e as { stderr?: string }).stderr ?? String(e)).trim() || `filldoc ${name} 실패`)
  }
}

export async function extractTemplate(repoRoot: string, absPath: string): Promise<Array<{ key: string }>> {
  const parsed = JSON.parse(await filldoc(repoRoot, "extract-doc", ["--template", absPath])) as { placeholders?: Array<{ key: string }> }
  return Array.isArray(parsed.placeholders) ? parsed.placeholders : []
}

export async function renderTemplate(repoRoot: string, template: string, data: unknown, output: string): Promise<void> {
  const dataFile = `${output}.data.json`
  writeFileSync(dataFile, JSON.stringify(data))
  await filldoc(repoRoot, "render-doc", ["--template", template, "--data", dataFile, "--output", output])
}

/** 등록 전 후처리: 이중 대괄호([[N1]]) 정리, 하이퍼링크 스타일·문서번호 링크 → 실제 링크, 시간표 Date 열 세로 병합(registry 옵션). */
export function finalizeDocx(
  bytes: Uint8Array,
  opts: { linkifyStyle?: string; mergeColumnHeader?: string; docLinks?: DocLinkEntry[] },
): Uint8Array {
  let out = new Uint8Array(collapseDoubleBrackets(bytes).docx)
  if (opts.linkifyStyle) out = new Uint8Array(linkifyStyledRuns(out, opts.linkifyStyle).docx)
  out = new Uint8Array(highlightMarkedSpans(out).docx)
  if (opts.docLinks?.length) out = new Uint8Array(linkifyDocNumbers(out, opts.docLinks).docx)
  if (opts.mergeColumnHeader) out = new Uint8Array(mergeRepeatedColumn(out, opts.mergeColumnHeader).docx)
  return out
}
