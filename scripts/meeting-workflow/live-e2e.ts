/**
 * 실제 Hermes 실행 E2E (TEST DATA). 앱 HTTP 경로만 사용한다:
 *   회의 생성 → 입력 파일 업로드 → Hermes 작업 요청(POST agent-jobs) → worker → Hermes Runs API → Hermes가 MCP로 파일 읽기·filldoc 호출
 *   → 결과 DOCX 다운로드 → 텍스트 readback → 자동 보관.
 *
 *   pnpm exec tsx scripts/meeting-workflow/live-e2e.ts http://127.0.0.1:3418 <out-dir> [task ...]
 */
import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"

import { docxText } from "../../lib/meeting-workflow/render.ts"
import { buildContributionsWorkbook } from "../../tests/meeting-workflow/fixtures/contributions-workbook.ts"
import { buildWorkbook } from "../../tests/meeting-workflow/fixtures/workbook.ts"

const base = process.argv[2]
const out = process.argv[3]
const only = process.argv.slice(4)
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base ?? "") || !out) {
  console.error("usage: live-e2e.ts http://127.0.0.1:<port> <out-dir> [task...]")
  process.exit(2)
}
mkdirSync(out, { recursive: true })
const log: string[] = []
const say = (s: string) => {
  const line = `${new Date().toISOString()} ${s}`
  console.log(line)
  log.push(line)
  writeFileSync(path.join(out, "live-e2e-log.txt"), log.join("\n") + "\n")
}

async function call(method: string, p: string, body?: unknown, form?: FormData) {
  const res = await fetch(base + p, { method, headers: body !== undefined ? { "content-type": "application/json", origin: base } : { origin: base }, body: form ?? (body !== undefined ? JSON.stringify(body) : undefined) })
  const ct = res.headers.get("content-type") ?? ""
  return { status: res.status, json: ct.includes("json") ? await res.json() : null, bytes: ct.includes("json") ? null : new Uint8Array(await res.arrayBuffer()) }
}

const MEETING = {
  committee: "ISO/IEC JTC 1/SC 6",
  group: "WG 7",
  name: "TEST DATA synthetic WG 7 interim meeting (live Hermes E2E)",
  startDate: "2027-06-07",
  endDate: "2027-06-10",
  timezone: "Asia/Seoul",
  venue: "Testville, Exampleland (TEST DATA)",
  mode: "hybrid",
  convenor: "Mx. Test CONVENOR",
  docNumber: "Nxxx",
  draftStage: "First draft",
}

const COMMON = "All data is synthetic TEST DATA. Use document number Nxxx for the header (do not invent numbers). Output in English."
const TASKS: Array<{ task: string; inputs: Array<"mm" | "contrib">; instruction: string; expect: string[] }> = [
  {
    task: "calling_notice",
    inputs: [],
    instruction: `${COMMON} Calling notice facts: interim meeting of JTC 1/SC 6/WG 7, 7–10 June 2027, hybrid, at "Example Conference Centre (TEST DATA)", 1 Example Street, Testville, Exampleland. Authorised by Resolution 9.9.9 (TEST DATA) of the JTC 1/SC 6 March 2027 meeting in Sampletown, Exampleland. Topics: TEST project 99901-1; TEST technical report 99902; all ongoing PWIs under WG 7; other issues. Registration deadline 24 May 2027 at https://meetings.example.invalid/test-0001 (include the GD/National Body sentence). Individual experts may attend with convenor approval (keep Annex A). Contacts: Mx. Test CONVENOR (SC 6/WG 7 Convenor) convenor@example.invalid; Mx. Test HOST (Contact of meeting host) host@example.invalid, Mobile +00-0000-0000. Contributions to SC 6/WG 7 Convenor (convenor@example.invalid) and SC 6 Secretariat (secretariat@example.invalid) by 24 May 2027. Remote participation: Zoom details at https://meetings.example.invalid/test-0001; invited experts receive separate access. No logistics document yet.`,
    expect: ["Calling notice", "Nxxx", "24 May 2027", "convenor@example.invalid", "Annex A"],
  },
  {
    task: "draft_agenda",
    inputs: ["mm"],
    instruction: `${COMMON} Prepare the First draft agenda from the uploaded Meeting Management workbook (sheets Config and _Work Items). Use the Excel classification only where it is explicit; otherwise decide joint/active/PWI sections from the references and say what you assumed. Next SC 6 plenary: August 2027. Unknown items may be TBD.`,
    expect: ["agenda", "99901-1", "99902"],
  },
  {
    task: "final_agenda",
    inputs: ["contrib", "mm"],
    instruction: `${COMMON} Prepare the Final agenda for distribution before the meeting. Start from the saved Draft Agenda (previous input) and incorporate the newly registered contributions listed in the uploaded contributions workbook. Keep base document numbers unchanged. Add the current contribution document numbers and titles in the Contributions row immediately after each Latest N-Doc row; ask about unclear placements.`,
    expect: ["Final agenda", "N9001", "N9002", "N9003", "N9004"],
  },
  {
    task: "draft_recommendations",
    inputs: ["contrib"],
    instruction: `${COMMON} Prepare DRAFT WG 7 recommendations for consideration at the meeting, based on the saved agenda and the contributions list. Use proposed wording only.`,
    expect: ["Recommendation"],
  },
  {
    task: "draft_resolutions",
    inputs: [],
    instruction: `${COMMON} Prepare DRAFT SC 6 resolutions proposed by WG 7 for the next SC 6 plenary, based on the saved draft recommendations. Label them draft and number them as in the SC 6 plenary (6.7.1, 6.7.2, ...).`,
    expect: ["WG 7 Resolutions", "Resolution 6.7.1"],
  },
]

async function main() {
  const status = await call("POST", "/api/hermes/status", {})
  say(`hermes status: ${JSON.stringify(status.json)}`)
  const m = await call("POST", "/api/meetings", MEETING)
  if (m.status !== 201) throw new Error(`meeting create ${m.status} ${JSON.stringify(m.json)}`)
  const meetingId = m.json.meeting.id as string
  say(`meeting ${meetingId}`)
  const uploads: Record<string, string> = {}
  for (const [key, name, bytes] of [["mm", "TEST-DATA-meeting-management.xlsx", buildWorkbook()], ["contrib", "TEST-DATA-registered-contributions.xlsx", buildContributionsWorkbook()]] as const) {
    writeFileSync(path.join(out, name), bytes)
    const form = new FormData()
    form.append("files", new File([Buffer.from(bytes)], name))
    const r = await call("POST", `/api/meetings/${meetingId}/inputs`, undefined, form)
    if (r.status !== 201) throw new Error(`upload ${r.status}`)
    uploads[key] = r.json.inputs[0].id
    say(`uploaded ${name} → ${uploads[key]}`)
  }
  const summary: Array<Record<string, unknown>> = []
  const artifactIds: string[] = []
  for (const t of TASKS) {
    if (only.length && !only.includes(t.task)) continue
    const created = await call("POST", `/api/meetings/${meetingId}/agent-jobs`, { task: t.task, instruction: t.instruction, inputIds: t.inputs.map((k) => uploads[k]), artifactIds })
    if (created.status !== 201 && created.status !== 200) throw new Error(`job create ${created.status} ${JSON.stringify(created.json)}`)
    const jobId = created.json.job.id as string
    say(`[${t.task}] job ${jobId} queued`)
    const started = Date.now()
    let job: Record<string, any> = created.json.job
    while (["queued", "running"].includes(job.status)) {
      await new Promise((r) => setTimeout(r, 10_000))
      job = (await call("GET", `/api/meetings/${meetingId}/agent-jobs/${jobId}`)).json.job
      if ((Date.now() - started) % 60_000 < 10_000) say(`[${t.task}] ${job.status} run=${job.hermesRunId ?? "-"} ${Math.round((Date.now() - started) / 1000)}s`)
    }
    say(`[${t.task}] finished: ${job.status} in ${Math.round((Date.now() - started) / 1000)}s ${job.error ?? ""}`)
    writeFileSync(path.join(out, `${t.task}-job.json`), JSON.stringify(job, null, 2))
    const entry: Record<string, unknown> = { task: t.task, jobId, status: job.status, runId: job.hermesRunId, error: job.error, seconds: Math.round((Date.now() - started) / 1000), artifacts: [] as unknown[] }
    for (const a of job.artifacts ?? []) {
      const dl = await call("GET", `/api/meetings/${meetingId}/artifacts/${a.id}/download`)
      const file = path.join(out, `${t.task}--${a.fileName}`)
      writeFileSync(file, dl.bytes!)
      const text = docxText(dl.bytes!).join("\n")
      writeFileSync(file.replace(/\.docx$/, ".txt"), text)
      const checks = Object.fromEntries(t.expect.map((e) => [e, text.includes(e)]))
      const adoptionClaims = text.split("\n").filter((l) => /\b(adopted|approved|agreed)\b/i.test(l) && !/\bnot\b|subject to|for (approval|adoption)|draft|proposed|to be/i.test(l))
      ;(entry.artifacts as unknown[]).push({ file, sha256: a.sha256, templateId: a.templateId, checks: a.checks, expected: checks, unresolved: (text.match(/\{\{|\}\}/g) ?? []).length, adoptionClaimLines: adoptionClaims.slice(0, 5) })
      say(`[${t.task}] artifact ${a.fileName} template=${a.templateId} expected=${JSON.stringify(checks)}`)
    }
    artifactIds.push(...job.artifacts.map((a: { id: string }) => a.id))
    entry.summary = job.result?.summary_ko
    entry.unplaced = job.result?.unplaced_items
    entry.clarifications = job.result?.clarifications
    summary.push(entry)
    writeFileSync(path.join(out, "live-e2e-summary.json"), JSON.stringify({ meetingId, base, summary }, null, 2))
  }
  say("done")
}

main().catch((e) => {
  say(`FATAL ${(e as Error).message}`)
  process.exit(1)
})
