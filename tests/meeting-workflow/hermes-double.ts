import path from "node:path"

import { extractTemplate, renderTemplate } from "../../lib/meeting-workflow/filldoc-cli.ts"
import { CALLING_NOTICE_TEST_DATA } from "./fixtures/calling-notice-data.ts"

/** TEST DOUBLE: Hermes가 받는 요청(경로 목록)을 읽어 filldoc CLI로 렌더하는 대역. */
export function parseRunInput(input: string) {
  const field = (name: string) => input.match(new RegExp(`^${name}: (.+)$`, "m"))?.[1] ?? ""
  const list = (name: string) => {
    const block = input.split(`${name}:\n`)[1]?.split("\n\n")[0] ?? ""
    return block.split("\n").filter((l) => l.startsWith("- ") && l !== "- (없음)").map((l) => { const [n, ...p] = l.slice(2).split(": "); return { name: n, path: p.join(": ") } })
  }
  return {
    jobId: field("job_id"),
    template: field("template").replace(/ \(.*\)$/, ""),
    outputDir: field("output folder"),
    inputs: list("attached files"),
    previous: list("previous documents"),
    references: list("reference documents (format rules for wording and tables, not meeting content)"),
    meeting: JSON.parse(input.split("meeting information (JSON):\n")[1].split("\n\n")[0]),
  }
}

export async function renderLikeHermes(input: string, outputName: string, data?: Record<string, unknown>) {
  const req = parseRunInput(input)
  const fields = data ?? (path.basename(req.template).startsWith("calling-notice") ? CALLING_NOTICE_TEST_DATA : Object.fromEntries((await extractTemplate(process.cwd(), req.template) as Array<{ key: string; isLoop?: boolean }>).map((p) => [p.key, p.isLoop ? [] : "TEST DATA"])))
  await renderTemplate(process.cwd(), req.template, fields, path.join(req.outputDir, outputName))
  return req
}
