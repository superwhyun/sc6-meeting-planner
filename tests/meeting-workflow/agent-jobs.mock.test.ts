/**
 * MOCK Hermes 계약 테스트. 여기의 Hermes는 테스트 대역(MockHermes)이며 실제 Hermes 실행 증거가 아니다.
 * 실제 Hermes→filldoc 실행은 scripts/meeting-workflow/live-e2e.ts 로 별도 검증한다.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import PizZip from "pizzip"

import { randomUUID } from "node:crypto"

import { beforeEach, describe, expect, it } from "vitest"
import { EventSchemas, RunFinishedInterruptOutcomeSchema } from "@ag-ui/core/schemas"

import { GET as artifactDownload } from "../../app/api/meetings/[meetingId]/artifacts/[artifactId]/download/route.ts"
import { POST as inputsPost } from "../../app/api/meetings/[meetingId]/inputs/route.ts"
import { DELETE as inputDelete } from "../../app/api/meetings/[meetingId]/inputs/[inputId]/route.ts"
import { DELETE as artifactDelete } from "../../app/api/meetings/[meetingId]/artifacts/[artifactId]/route.ts"
import { DELETE as jobDelete } from "../../app/api/meetings/[meetingId]/agent-jobs/[jobId]/route.ts"
import { GET as jobEvents } from "../../app/api/meetings/[meetingId]/agent-jobs/[jobId]/events/route.ts"
import { GET as jobsGet, POST as jobsPost } from "../../app/api/meetings/[meetingId]/agent-jobs/route.ts"
import { POST as createMeetingRoute } from "../../app/api/meetings/route.ts"
import { exchangeRoot, outputDir } from "../../lib/meeting-workflow/agent/files.ts"
import { HermesHttpError, type HermesClient, type HermesRun } from "../../lib/meeting-workflow/agent/hermes.ts"
import { acknowledgeUnknown, listDocuments, listInputs, createJob, getJob, processNextJob, reconcileRunning, requestCancel } from "../../lib/meeting-workflow/agent/jobs.ts"
import { parseRunInput, renderLikeHermes } from "./hermes-double.ts"
import { updateMeeting } from "../../lib/meeting-workflow/service.ts"
import { replaceStageTemplate, stageTemplate } from "../../lib/meeting-workflow/stage-templates.ts"
import { ACCEPT_REMAINING_TBD, AGENT_TASKS, AGENT_TASK_LABELS, buildInput } from "../../lib/meeting-workflow/agent/prompt.ts"
import { getDb } from "../../lib/meeting-workflow/db.ts"
import { RESOLUTION_RECOMMENDATION_NOTE } from "../../lib/meeting-workflow/file-limits.ts"
import { addContribution } from "../../lib/meeting-workflow/contributions.ts"
import { extractTemplate } from "../../lib/meeting-workflow/filldoc-cli.ts"
import { docxText } from "../../lib/meeting-workflow/render.ts"
import { syncWorkItemsFromSheet, updateMeetingWorkItem } from "../../lib/meeting-workflow/work-items.ts"
import { buildContributionsWorkbook } from "./fixtures/contributions-workbook.ts"
import { CALLING_NOTICE_TEST_DATA } from "./fixtures/calling-notice-data.ts"
import { ctx, freshDataDir, req, TEST_MEETING } from "./helpers.ts"

type Behaviour = "render_ok" | "invalid_json" | "claims_missing" | "clarify" | "hang" | "fail" | "unknown" | "no_output" | "prose_render" | "unreadable" | "unresolved"

/** 각 job에 대해 Hermes에 보낸 요청 본문. */
const sent = new Map<string, string>()
const request = (jobId: string) => parseRunInput(sent.get(jobId)!)

class MockHermes {
  baseUrl = "http://127.0.0.1:1"
  keys: string[] = []
  requests: Array<{ model?: string; provider?: string }> = []
  runs = new Map<string, { jobId: string; polls: number; stopped: boolean }>()
  stops: string[] = []
  constructor(public behaviour: Behaviour = "render_ok") {}
  async createRun(a: { input: string; instructions?: string; idempotencyKey: string; model?: string; provider?: string }) {
    this.requests.push(a)
    sent.set(a.input.match(/job_id: (\S+)/)![1], a.input)
    const existing = [...this.runs.entries()].find(([, r]) => this.keys.includes(a.idempotencyKey) && r.jobId === a.input.match(/job_id: (\S+)/)![1])
    this.keys.push(a.idempotencyKey)
    if (existing) return { runId: existing[0], replayed: true }
    const runId = `run_${randomUUID().replace(/-/g, "").slice(0, 24)}`
    this.runs.set(runId, { jobId: a.input.match(/job_id: (\S+)/)![1], polls: 0, stopped: false })
    return { runId, replayed: false }
  }
  async stopRun(runId: string) {
    this.stops.push(runId)
    this.runs.get(runId)!.stopped = true
  }
  async getRun(runId: string): Promise<HermesRun> {
    const r = this.runs.get(runId)
    if (!r) throw new HermesHttpError(404, "not_found", "no run")
    r.polls++
    if (r.stopped) return { run_id: runId, status: "cancelled" }
    if (this.behaviour === "hang") return { run_id: runId, status: "running" }
    if (this.behaviour === "unknown") return { run_id: runId, status: "unknown" }
    if (this.behaviour === "fail") return { run_id: runId, status: "failed", error: "provider error (mock)" }
    if (r.polls === 1) return { run_id: runId, status: "running" }
    if (this.behaviour === "render_ok" || this.behaviour === "clarify" || this.behaviour === "prose_render") {
      // MOCK: Hermes가 했을 도구 호출을 대신 수행 (실제 filldoc CLI 사용)
      if (!this.rendered.has(runId)) {
        this.rendered.add(runId)
        await renderLikeHermes(sent.get(r.jobId)!, "Calling-Notice-MOCK.docx")
      }
    }
    if (this.behaviour === "unreadable" || this.behaviour === "unresolved") {
      const zip = new PizZip()
      zip.file(this.behaviour === "unreadable" ? "note.txt" : "word/document.xml", '<w:document><w:body><w:p><w:r><w:t>{{missing}}</w:t></w:r></w:p></w:body></w:document>')
      writeFileSync(`${exchangeRoot()}/${r.jobId}/outputs/broken.docx`, zip.generate({ type: "nodebuffer" }))
    }
    const outputs = this.behaviour === "no_output" ? [] : [{ output_name: this.behaviour === "claims_missing" ? "Ghost.docx" : "Calling-Notice-MOCK.docx", template_id: "calling-notice-sc6-v1" }]
    const status = this.behaviour === "clarify" ? "needs_clarification" : "completed"
    const output = this.behaviour === "prose_render" ? "요청하신 문서를 만들었습니다." : this.behaviour === "invalid_json" ? "Here is your document, it is great." : JSON.stringify({ status, summary_ko: "MOCK 요약", outputs, clarifications: status === "needs_clarification" ? [{ question: "등록 마감일은?" }] : [], confirmed_facts: [], assumptions: [], unplaced_items: [] })
    return { run_id: runId, status: "completed", output }
  }
  rendered = new Set<string>()
}

const deps = (m: MockHermes, extra: Record<string, unknown> = {}) => ({ client: m as unknown as HermesClient, workerId: "w-test", pollMs: 1, leaseMs: 60_000, sleep: async () => {}, ...extra })

let meetingId: string
beforeEach(async () => {
  freshDataDir()
  const res = await createMeetingRoute(req("/api/meetings", { method: "POST", body: TEST_MEETING }), ctx({}))
  meetingId = (await res.json()).meeting.id
})

async function upload(name: string, bytes: Uint8Array, note?: string) {
  const form = new FormData()
  form.append("files", new File([Buffer.from(bytes)], name))
  if (note) form.append("note", note)
  return inputsPost(req(`/api/meetings/${meetingId}/inputs`, { method: "POST", form }), ctx({ meetingId }))
}

describe("MOCK Hermes — durable agent jobs", () => {
  it("retries Minutes when a Work Item row omits numbers recorded elsewhere on the Minutes page", async () => {
    const [item] = syncWorkItemsFromSheet(meetingId, { fetcher: () => [
      ["Reference", "Document title", "Current stage"],
      ["ISO/IEC PWI 11111", "Test report", "00.00"],
    ] }).items
    updateMeeting(meetingId, { contributionStartNo: "N601", outputStartNo: "N650" }, 1)
    addContribution(meetingId, { workItemId: item.id, title: "Test contribution" }, "input.txt", Buffer.from("TEST input"))
    addContribution(meetingId, { workItemId: item.id, title: "Revised text", kind: "output" }, "output.txt", Buffer.from("TEST output"))
    updateMeetingWorkItem(meetingId, item.id, { decisionNote: "수정문을 회람하기로 함." })
    const job = createJob(meetingId, { task: "meeting_minutes", generationMode: "draft" }).job
    const label = item.acronym ? `${item.shortId} (${item.acronym})` : item.shortId

    function mockMinutes(reference: string, narrative: string) {
      const mock = new MockHermes("no_output")
      const createRun = mock.createRun.bind(mock)
      mock.createRun = async (args) => {
        const p = parseRunInput(args.input)
        const placeholders = await extractTemplate(process.cwd(), p.template) as Array<{ key: string; isLoop?: boolean }>
        await renderLikeHermes(args.input, "minutes.docx", {
          ...Object.fromEntries(placeholders.map((entry) => [entry.key, entry.isLoop ? [] : "TEST"])),
          "discussion-rows": [{ "discussion-work-item": label, "discussion-reference": reference, "discussion-narrative": narrative }],
        })
        return createRun(args)
      }
      return mock
    }

    await processNextJob(deps(mockMinutes("—", "The group agreed to circulate the revised text (N650).")))
    expect(sent.get(job.id)).toContain(`required Discussion rows (JSON):\n${JSON.stringify([{ label, inputNumbers: ["N601"], outputNumbers: ["N650"] }], null, 2)}`)
    expect(sent.get(job.id)).not.toMatch(/"(?:projectEditorRegistry|liaisonRepresentatives)"/)
    expect(getJob(meetingId, job.id)).toMatchObject({ status: "queued", draftRetry: true, artifacts: [] })

    await processNextJob(deps(mockMinutes("N601", "The group agreed to circulate the revised text (N650).")))
    expect(getJob(meetingId, job.id)).toMatchObject({ status: "succeeded", artifacts: [{ fileName: "minutes.docx" }] })
  })

  it("upload → job → (mock) Hermes renders via filldoc → succeeded with verified artifact → automatically stored document", async () => {
    const up = await upload("TEST contributions.xlsx", buildContributionsWorkbook())
    expect(up.status).toBe(201)
    const input = (await up.json()).inputs[0]
    const res = await jobsPost(req(`/api/meetings/${meetingId}/agent-jobs`, { method: "POST", body: { task: "calling_notice", instruction: "TEST", inputIds: [input.id] } }), ctx({ meetingId }))
    expect(res.status).toBe(201)
    const job = (await res.json()).job
    const m = new MockHermes()
    expect(await processNextJob(deps(m))).toBe(job.id)
    const done = getJob(meetingId, job.id)
    expect(done.status).toBe("succeeded")
    expect(done.hermesRunId).toMatch(/^run_/)
    expect(m.keys).toEqual([`mw-job-${job.id}`])
    expect(done.artifacts).toHaveLength(1)
    expect(done.artifacts[0].checks).toEqual({ unresolved: [], readable: true })
    const dl = await artifactDownload(req(`/api/meetings/${meetingId}/artifacts/${done.artifacts[0].id}/download`), ctx({ meetingId, artifactId: done.artifacts[0].id }))
    expect(docxText(new Uint8Array(await dl.arrayBuffer())).join("\n")).toContain("Calling notice for")
    expect(listDocuments(meetingId).map((d) => d.id)).toContain(done.artifacts[0].id)

  })

  it("accepts a natural-language completion with a real filldoc output", async () => {
    const { job } = createJob(meetingId, { task: "calling_notice", instruction: "자연어 답변" })
    await processNextJob(deps(new MockHermes("prose_render")))
    expect(getJob(meetingId, job.id)).toMatchObject({ status: "succeeded", result: { summary_ko: "요청하신 문서를 만들었습니다." } })
  })

  it("keeps text-only replies visible for follow-up instead of failing a JSON contract", async () => {
    const { job } = createJob(meetingId, { task: "calling_notice", instruction: "질문해 주세요" })
    await processNextJob(deps(new MockHermes("invalid_json")))
    const done = getJob(meetingId, job.id)
    expect(done.status).toBe("needs_clarification")
    expect(done.result?.summary_ko).toContain("Here is your document")
    expect(done.error).toBeNull()
  })

  it("passes only selected documents between stages, with meeting ownership enforced", async () => {
    const { job } = createJob(meetingId, { task: "calling_notice", instruction: "첫 문서" })
    await processNextJob(deps(new MockHermes()))
    const artifact = getJob(meetingId, job.id).artifacts[0]
    const other = createJob(meetingId, { task: "draft_agenda", instruction: "첨부 없이" }).job
    await processNextJob(deps(new MockHermes()))
    expect(request(other.id).previous).toEqual([])
    const selected = createJob(meetingId, { task: "meeting_minutes", instruction: "이전 문서 반영", artifactIds: [artifact.id] }).job
    await processNextJob(deps(new MockHermes()))
    expect(request(selected.id).previous[0].name).toBe(artifact.fileName)
    expect(readFileSync(request(selected.id).previous[0].path).length).toBe(artifact.size)
    const foreign = await createMeetingRoute(req("/api/meetings", { method: "POST", body: { name: "다른 회의" } }), ctx({}))
    const foreignId = (await foreign.json()).meeting.id
    expect(() => createJob(foreignId, { task: "meeting_minutes", artifactIds: [artifact.id] })).toThrow(/문서를 찾을 수 없습니다/)
  })

  it("AG meetings have no Recommendations; Resolutions takes the latest Meeting Minutes", async () => {
    const ag = (await (await createMeetingRoute(req("/api/meetings", { method: "POST", body: { name: "TEST AG", group: "AG 6", groupType: "AG" } }), ctx({}))).json()).meeting.id
    for (const t of ["final_agenda", "meeting_minutes", "draft_resolutions"] as const) {
      await replaceStageTemplate(t, `${t}.docx`, new Uint8Array(readFileSync(stageTemplate(t).absPath)), "AG")
    }
    expect(() => createJob(ag, { task: "draft_recommendations", instruction: "권고" })).toThrow(/AG에는 Recommendations 단계가 없습니다/)
    expect(() => createJob(ag, { task: "draft_resolutions", instruction: "결의" })).toThrow(/먼저 Meeting Minutes/)
    const mins = createJob(ag, { task: "meeting_minutes", instruction: "회의록" }).job
    await processNextJob(deps(new MockHermes()))
    const minsDoc = getJob(ag, mins.id).artifacts[0]
    const res = createJob(ag, { task: "draft_resolutions" }).job
    expect(res.artifactIds).toEqual([minsDoc.id])
    expect(res.instruction).toContain("AG·AHG는 결정 권한이 없고")
    // Final Agenda: no WG/SC CSV lists needed, AG prompt, no work items sent to Hermes
    const fin = createJob(ag, { task: "final_agenda" }).job
    expect(fin.instruction).toContain("Work Item이 없습니다")
    await processNextJob(deps(new MockHermes()))
    await processNextJob(deps(new MockHermes()))
    expect(sent.get(fin.id)).not.toContain("work items master")
    expect(sent.get(mins.id)).toContain("resolution checklist & contributions (JSON):")
    expect(sent.get(res.id)).toContain("resolution checklist & contributions (JSON):")
  })

  it("Resolutions automatically takes the latest Recommendations document as input", async () => {
    expect(() => createJob(meetingId, { task: "draft_resolutions", instruction: "결의" })).toThrow(/먼저 Recommendations/)
    const rec = createJob(meetingId, { task: "draft_recommendations", instruction: "권고" }).job
    await processNextJob(deps(new MockHermes()))
    const recDoc = getJob(meetingId, rec.id).artifacts[0]
    const res = createJob(meetingId, { task: "draft_resolutions", instruction: "결의" }).job
    expect(res.artifactIds).toEqual([recDoc.id])
    await processNextJob(deps(new MockHermes()))
    expect(request(res.id).previous.map((f: { name: string }) => f.name)).toEqual([recDoc.fileName])
    expect(sent.get(rec.id)).toContain("resolution checklist & contributions (JSON):")
    expect(sent.get(res.id)).toContain("resolution checklist & contributions (JSON):")
    const refs = request(res.id).references as Array<{ name: string; path: string }>
    expect(refs.map((r) => r.name)).toEqual(["SC 6 resolution patterns"])
    expect(readFileSync(refs[0].path, "utf8")).toContain("Extension of the lifetime of the ongoing PWIs")
  })

  it("uses the uploaded Recommendations instead of generated ones and preserves the source of queued jobs", async () => {
    const task = "draft_resolutions"
    updateMeeting(meetingId, { meetingDecisions: { nextInterim: "Old checklist decision" } }, 1)
    const editedDoc = (text: string) => {
      const doc = new PizZip(readFileSync(stageTemplate("draft_recommendations").absPath))
      doc.file("word/document.xml", `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`)
      return doc.generate({ type: "nodebuffer" })
    }
    const first = await upload("Edited.docx", editedDoc("First edited recommendation"), RESOLUTION_RECOMMENDATION_NOTE)
    expect(first.status).toBe(201)
    const firstId = (await first.json()).inputs[0].id
    const submitResolution = () => jobsPost(req(`/api/meetings/${meetingId}/agent-jobs`, { method: "POST", body: { task } }), ctx({ meetingId }))
    const firstJob = (await (await submitResolution()).json()).job
    expect(firstJob).toMatchObject({ inputIds: [firstId], artifactIds: [] })

    const rec = createJob(meetingId, { task: "draft_recommendations" }).job
    const second = await upload("Edited again.docx", editedDoc("Second edited recommendation"), RESOLUTION_RECOMMENDATION_NOTE)
    expect(second.status).toBe(201)
    const secondId = (await second.json()).inputs[0].id
    expect((await upload("Invalid.csv", Buffer.from("N number,Title\n612,Test"), RESOLUTION_RECOMMENDATION_NOTE)).status).toBe(400)
    expect(listInputs(meetingId).filter(({ note }) => note === RESOLUTION_RECOMMENDATION_NOTE).map(({ id }) => id)).toEqual([secondId])

    const mock = new MockHermes()
    const createRun = mock.createRun.bind(mock)
    mock.createRun = async (args) => {
      expect(args.instructions).toContain("Do not add decisions from the checklist or other sources that the user omitted from this file")
      return createRun(args)
    }
    expect(await processNextJob(deps(mock))).toBe(firstJob.id)
    const older = request(firstJob.id)
    expect(older.inputs).toEqual([])
    expect(older.previous.map(({ name }) => name)).toEqual(["Edited.docx"])
    expect(docxText(readFileSync(older.previous[0].path))).toContain("First edited recommendation")
    expect(sent.get(firstJob.id)).not.toContain("Old checklist decision")
    expect(sent.get(firstJob.id)).not.toContain("resolution checklist & contributions (JSON):")
    expect(sent.get(firstJob.id)).toContain("업로드한 Recommendation DOCX의 권고")
    const generatedResolution = getJob(meetingId, firstJob.id).artifacts[0]
    const download = await artifactDownload(req(`/api/meetings/${meetingId}/artifacts/${generatedResolution.id}/download`), ctx({ meetingId, artifactId: generatedResolution.id }))
    const wrongFile = await upload("Renamed Recommendation.docx", new Uint8Array(await download.arrayBuffer()), RESOLUTION_RECOMMENDATION_NOTE)
    expect(wrongFile.status).toBe(400)
    expect(await wrongFile.json()).toMatchObject({ error: expect.stringContaining("이미 생성된 Resolution") })
    const editedResolution = await upload("Edited Resolution.docx", editedDoc("Resolution 6.7.1 Interim meeting"), RESOLUTION_RECOMMENDATION_NOTE)
    expect(editedResolution.status).toBe(400)
    expect(await editedResolution.json()).toMatchObject({ error: expect.stringContaining("Resolution 형식") })
    expect(await processNextJob(deps(new MockHermes()))).toBe(rec.id)
    const recDoc = getJob(meetingId, rec.id).artifacts[0]
    const secondJob = (await (await submitResolution()).json()).job
    expect(secondJob).toMatchObject({ inputIds: [secondId], artifactIds: [] })
    await processNextJob(deps(mock))
    expect(request(secondJob.id).previous.map(({ name }) => name)).toEqual(["Edited again.docx"])

    const removed = await inputDelete(req(`/api/meetings/${meetingId}/inputs/${secondId}`, { method: "DELETE" }), ctx({ meetingId, inputId: secondId }))
    expect(removed.status).toBe(200)
    expect((await (await submitResolution()).json()).job).toMatchObject({ inputIds: [], artifactIds: [recDoc.id] })
  })

  it("sends the latest meeting/time/Zoom at run time and treats an updated timetable as a new request", async () => {
    const details = updateMeeting(meetingId, { zoomUrl: "https://zoom.example.invalid/first", timetable: [{ date: "2027-06-07", session: "am1", enabled: true, start: "09:00", end: "10:30", agendaItemIds: [], notes: "General discussion" }] }, 1)
    const first = createJob(meetingId, { task: "meeting_minutes", instruction: "saved schedule" }).job
    updateMeeting(meetingId, { zoomUrl: "https://zoom.example.invalid/updated", timetable: [{ ...details.timetable[0], start: "09:30" }] }, details.version)
    const second = createJob(meetingId, { task: "meeting_minutes", instruction: "saved schedule" })
    expect(second.deduplicated).toBe(false)
    expect(second.job.id).not.toBe(first.id)
    await processNextJob(deps(new MockHermes()))
    // runs use the latest meeting information (only the model comes from the request snapshot)
    const context = request(first.id)
    expect(context.meeting.zoomUrl).toBe("https://zoom.example.invalid/updated")
    expect(context.meeting.timetable[0].start).toBe("09:30")
    await processNextJob(deps(new MockHermes()))
    const updated = request(second.job.id)
    expect(updated.meeting.zoomUrl).toBe("https://zoom.example.invalid/updated")
    expect(updated.meeting.timetable[0].start).toBe("09:30")
    const draft = createJob(meetingId, { task: "draft_agenda", instruction: "draft with schedule" }).job
    await processNextJob(deps(new MockHermes()))
    const draftContext = request(draft.id)
    expect(draftContext.meeting.zoomUrl).toBe("https://zoom.example.invalid/updated")
    expect(draftContext.meeting.timetable[0].start).toBe("09:30")
  })

  it("sends the user-replaced stage template path and post-processes the rendered output", async () => {
    const original = readFileSync("template/meeting-workflow/template-agenda-sc6-wg7.docx")
    const zip = new PizZip(original)
    zip.file("word/document.xml", zip.file("word/document.xml")!.asText().replace("13. Closing of the meeting", "13. Closing of the meeting (TEST replaced)"))
    const replaced = await replaceStageTemplate("final_agenda", "My Final Agenda.docx", new Uint8Array(zip.generate({ type: "nodebuffer" })))
    expect(replaced.template.ok).toBe(true)
    const wg = (await (await upload("WG list.csv", new TextEncoder().encode("N number,Title\n612,TEST DATA WG doc\n"))).json()).inputs[0].id
    const sc = (await (await upload("SC list.csv", new TextEncoder().encode("N number,Title\n18900,TEST DATA SC doc\n"))).json()).inputs[0].id
    const job = createJob(meetingId, { task: "final_agenda", instruction: `replaced template\n${ACCEPT_REMAINING_TBD}`, inputIds: [wg, sc] }).job
    await processNextJob(deps(new MockHermes()))
    const r = request(job.id)
    expect(r.template).toMatch(/templates\/final-agenda-sc6-wg7-v1\/[0-9a-f]{64}\.docx$/)
    expect(r.inputs).toEqual([
      { name: "WG document list (CSV) — WG list.csv", path: expect.stringMatching(/inputs\/.+\.csv$/) },
      { name: "SC document list (CSV) — SC list.csv", path: expect.stringMatching(/inputs\/.+\.csv$/) },
    ])
    expect(readFileSync(r.inputs[0].path, "utf8")).toContain("TEST DATA WG doc")
    const done = getJob(meetingId, job.id)
    expect(done.status).toBe("succeeded")
    expect(done.artifacts[0].templateId).toBe("final-agenda-sc6-wg7-v1")
    const stored = artifactDownload(req(`/api/meetings/${meetingId}/artifacts/${done.artifacts[0].id}/download`), ctx({ meetingId, artifactId: done.artifacts[0].id }))
    expect(docxText(Buffer.from(await (await stored).arrayBuffer())).join("\n")).toContain("(TEST replaced)")
  })

  it("uses the saved model and starts a new session when a follow-up changes models", async () => {
    const selected = updateMeeting(meetingId, { model: "Model-A", modelProvider: "spark" }, 1)
    const first = createJob(meetingId, { task: "calling_notice", instruction: "first model" }).job
    const client = new MockHermes()
    await processNextJob(deps(client))
    expect(client.requests[0]).toMatchObject({ model: "Model-A", provider: "spark" })
    updateMeeting(meetingId, { model: "Model-B" }, selected.version)
    const follow = createJob(meetingId, { task: "calling_notice", instruction: "different model", parentJobId: first.id }).job
    expect(follow.hermesSessionId).not.toBe(first.hermesSessionId)
    const next = new MockHermes()
    await processNextJob(deps(next))
    expect(next.requests[0]).toMatchObject({ model: "Model-B", provider: "spark" })
    expect(sent.get(follow.id)).toContain("previous request in this thread:\nfirst model\nyour previous reply:\nMOCK 요약")
  })

  it("deduplicates identical requests and blocks concurrent double processing", async () => {
    const a = createJob(meetingId, { task: "calling_notice", instruction: "same" })
    const b = createJob(meetingId, { task: "calling_notice", instruction: "same" })
    expect(b.deduplicated).toBe(true)
    expect(b.job.id).toBe(a.job.id)
    const m = new MockHermes()
    const [x, y] = await Promise.all([processNextJob(deps(m, { workerId: "w1" })), processNextJob(deps(m, { workerId: "w2" }))])
    expect([x, y].filter(Boolean)).toHaveLength(1)
    expect(m.keys).toHaveLength(1)
  })

  it.each([
    ["unreadable", "failed", /파일 검사 실패/],
    ["unresolved", "failed", /파일 검사 실패/],
    ["fail", "failed", /provider error/],
    ["unknown", "unknown_execution", /unknown/],
  ] as const)("Hermes outcome %s → %s (never reported as success)", async (behaviour, status, msg) => {
    const { job } = createJob(meetingId, { task: "calling_notice", instruction: `case ${behaviour}` })
    await processNextJob(deps(new MockHermes(behaviour)))
    const j = getJob(meetingId, job.id)
    expect(j.status).toBe(status)
    expect(j.error).toMatch(msg)
  })

  it("needs_clarification keeps artifacts; follow-up reuses the Hermes session and copies previous outputs", async () => {
    const { job } = createJob(meetingId, { task: "calling_notice", instruction: "draft" })
    await processNextJob(deps(new MockHermes("clarify")))
    const j = getJob(meetingId, job.id)
    expect(j.status).toBe("needs_clarification")
    expect(j.result?.clarifications[0].question).toContain("마감일")
    const follow = createJob(meetingId, { task: "calling_notice", instruction: "마감일은 TEST", parentJobId: job.id }).job
    expect(follow.hermesSessionId).toBe(j.hermesSessionId)
    await processNextJob(deps(new MockHermes()))
    expect(request(follow.id).previous.map((p) => p.name).join()).toContain("Calling-Notice-MOCK.docx")
  })

  it.each(AGENT_TASKS)("streams and resumes AG-UI questions for %s", async (task) => {
    if (task === "draft_resolutions") {
      createJob(meetingId, { task: "draft_recommendations" })
      await processNextJob(deps(new MockHermes()))
    }
    const inputNames = task === "final_agenda" ? ["wg.csv", "sc.csv"] : []
    const inputs = await Promise.all(inputNames.map(async (name) => {
      const res = await upload(name, Buffer.from("N number,Title\n612,Test document\n"))
      expect(res.status).toBe(201)
      return (await res.json()).inputs[0].id as string
    }))
    const { job } = createJob(meetingId, { task, inputIds: inputs })
    const mock = new MockHermes("no_output")
    const createRun = mock.createRun.bind(mock)
    mock.createRun = async (args) => {
      expect(args.instructions).toContain(`CLARIFICATION POLICY FOR ${AGENT_TASK_LABELS[task]}`)
      return createRun(args)
    }
    const question = "자료에서 확인되지 않는 내용을 알려주세요."
    mock.getRun = async (runId) => ({ run_id: runId, status: "completed", output: JSON.stringify({ status: "needs_clarification", summary_ko: "추가 확인 필요", clarifications: [{ question }] }) })
    await processNextJob(deps(mock))

    const eventsPath = `/api/meetings/${meetingId}/agent-jobs/${job.id}/events`
    const stream = await jobEvents(req(eventsPath), ctx({ meetingId, jobId: job.id }))
    expect(stream.headers.get("content-type")).toContain("text/event-stream")
    const events = (await stream.text()).trim().split("\n\n").map((frame) => EventSchemas.parse(JSON.parse(frame.slice(6))))
    expect(events.map((event) => event.type)).toEqual(["RUN_STARTED", "STATE_SNAPSHOT", "MESSAGES_SNAPSHOT", "RUN_FINISHED"])
    const end = events.at(-1)
    if (end?.type !== "RUN_FINISHED") throw new Error("Expected the run to finish")
    const [interrupt] = RunFinishedInterruptOutcomeSchema.parse(end.outcome).interrupts
    expect(interrupt.message).toBe(question)

    const resume = (interruptId: string, payload: string) => jobsPost(req(`/api/meetings/${meetingId}/agent-jobs`, {
      method: "POST",
      body: { task, parentJobId: job.id, resume: [{ interruptId, status: "resolved", payload }] },
    }), ctx({ meetingId }))
    expect((await resume("wrong-id", "2027-05-24")).status).toBe(400)
    expect((await resume(interrupt.id, "   ")).status).toBe(400)
    const answer = task === "draft_agenda" ? `2027-05-24\n${ACCEPT_REMAINING_TBD}` : "2027-05-24"
    const created = await resume(interrupt.id, answer)
    expect(created.status).toBe(201)
    const follow = (await created.json()).job
    expect(follow).toMatchObject({ parentJobId: job.id, inputIds: inputs, artifactIds: job.artifactIds, hermesSessionId: job.hermesSessionId, instruction: answer })
    await processNextJob(deps(new MockHermes()))
    expect(getJob(meetingId, follow.id).status).toBe("succeeded")
    expect(sent.get(follow.id)).toContain(question)
    const replay = await resume(interrupt.id, answer)
    expect(replay.status).toBe(200)
    expect(await replay.json()).toMatchObject({ deduplicated: true, job: { id: follow.id } })
    expect((await resume(interrupt.id, "2027-05-25")).status).toBe(409)
  })

  it("keeps the original request and every answer after a second clarification", async () => {
    const task = "calling_notice"
    const clarify = async (question: string) => {
      const mock = new MockHermes("no_output")
      mock.getRun = async (runId) => ({ run_id: runId, status: "completed", output: question })
      await processNextJob(deps(mock))
    }
    const answer = (parentJobId: string, payload: string) => createJob(meetingId, {
      task, parentJobId, resume: [{ interruptId: `${parentJobId}:clarification`, status: "resolved", payload }],
    }).job

    const first = createJob(meetingId, { task, instruction: "하이브리드 회의 공지를 작성해 주세요." }).job
    await clarify("회의장 주소를 알려주세요.")
    const second = answer(first.id, "회의장 주소는 예시로 1번지입니다.")
    await clarify("등록 마감일을 알려주세요.")
    const third = answer(second.id, "등록 마감일은 2027-05-24입니다.")
    await processNextJob(deps(new MockHermes()))

    const request = sent.get(third.id)!
    expect(request).toContain(`${first.instruction}\nyour previous reply:\n회의장 주소를 알려주세요.`)
    expect(request).toContain(`${second.instruction}\nyour previous reply:\n등록 마감일을 알려주세요.`)
    expect(request).toContain(`User prompt:\n${third.instruction}`)
    expect(getJob(meetingId, third.id).status).toBe("succeeded")
  })

  it("keeps all questions answerable when Hermes leaves an invalid DOCX", async () => {
    const task = "calling_notice"
    const { job } = createJob(meetingId, { task })
    const mock = new MockHermes("no_output")
    const questions = ["회의장 주소를 알려주세요.", "등록 마감일을 알려주세요."]
    mock.getRun = async (runId) => {
      const zip = new PizZip()
      zip.file("word/document.xml", '<w:document><w:body><w:p><w:r><w:t>{{missing}}</w:t></w:r></w:p></w:body></w:document>')
      writeFileSync(`${outputDir(job.id)}/invalid.docx`, zip.generate({ type: "nodebuffer" }))
      const reply = { status: "needs_clarification", clarifications: [{ question: questions[0] }, questions[1], "", questions[0]] }
      return { run_id: runId, status: "completed", output: "```JSON\n" + JSON.stringify(reply) + "\n```" }
    }
    await processNextJob(deps(mock))
    const stored = getJob(meetingId, job.id)
    expect(stored.status).toBe("needs_clarification")
    expect(stored.error).toMatch(/문서 파일 검사 실패/)
    expect(stored.result?.clarifications).toEqual(questions.map((question) => ({ question })))
    expect(listDocuments(meetingId)).toEqual([])

    // Earlier versions marked a response with questions and a bad artifact as failed.
    getDb().prepare("UPDATE agent_jobs SET status = 'failed' WHERE id = ?").run(job.id)
    const eventsPath = `/api/meetings/${meetingId}/agent-jobs/${job.id}/events`
    const stream = await jobEvents(req(eventsPath), ctx({ meetingId, jobId: job.id }))
    const events = (await stream.text()).trim().split("\n\n").map((frame) => EventSchemas.parse(JSON.parse(frame.slice(6))))
    const end = events.at(-1)
    if (end?.type !== "RUN_FINISHED") throw new Error("Expected an interrupt")
    const [interrupt] = RunFinishedInterruptOutcomeSchema.parse(end.outcome).interrupts
    expect(interrupt.message).toBe(questions.join("\n"))

    // Enough newer rows to push the unanswered question out of the recent-job list.
    getDb().prepare(`
      WITH RECURSIVE sequence(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM sequence WHERE n < 100)
      INSERT INTO agent_jobs (id, meeting_id, task, instruction, input_ids, status, request_hash,
        idempotency_key, hermes_session_id, timeout_seconds, created_at, updated_at)
      SELECT 'history-' || n, meeting_id, task, instruction, input_ids, 'cancelled', request_hash,
        'history-' || n, hermes_session_id, timeout_seconds, created_at, updated_at
      FROM sequence CROSS JOIN agent_jobs WHERE id = ?
    `).run(job.id)
    const overview = async () => (await (await jobsGet(req(`/api/meetings/${meetingId}/agent-jobs`), ctx({ meetingId }))).json())
    const before = await overview()
    expect(before.jobs).toHaveLength(100)
    expect(before.jobs).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: job.id })]))
    expect(before.pendingClarifications).toMatchObject([{ jobId: job.id, clarification: { id: interrupt.id, message: interrupt.message } }])
    const follow = createJob(meetingId, { task, parentJobId: job.id, resume: [{ interruptId: interrupt.id, status: "resolved", payload: "주소는 예시로 1번지, 등록 마감은 2027-05-24입니다." }] }).job
    expect((await overview()).pendingClarifications).toEqual([])
    await processNextJob(deps(new MockHermes()))
    expect(getJob(meetingId, follow.id).status).toBe("succeeded")
    expect(request(follow.id).previous).toEqual([])
    expect(sent.get(follow.id)).toContain(questions.join("\n"))
  })

  it("asks about rendered TBD before registering the DOCX unless the user accepts it", async () => {
    const task = "calling_notice"
    const mock = new MockHermes("no_output")
    const createRun = mock.createRun.bind(mock)
    mock.createRun = async (args) => {
      const run = await createRun(args)
      await renderLikeHermes(args.input, "notice.docx", { ...CALLING_NOTICE_TEST_DATA, meeting_kind: "==TBD==" })
      return run
    }
    mock.getRun = async (runId) => ({ run_id: runId, status: "completed", output: "문서 작성을 완료했습니다." })

    const { job } = createJob(meetingId, { task })
    await processNextJob(deps(mock))
    const pending = getJob(meetingId, job.id)
    expect(pending.status).toBe("needs_clarification")
    expect(pending.result?.clarifications[0].question).toContain("초안에 아래 TBD가 남았습니다")
    expect(pending.result?.clarifications[0].question).toContain(ACCEPT_REMAINING_TBD)
    expect(listDocuments(meetingId)).toHaveLength(0)

    const { job: accepted } = createJob(meetingId, {
      task, parentJobId: job.id,
      resume: [{ interruptId: `${job.id}:clarification`, status: "resolved", payload: ACCEPT_REMAINING_TBD }],
    })
    await processNextJob(deps(mock))
    expect(getJob(meetingId, accepted.id).status).toBe("succeeded")
    expect(listDocuments(meetingId)).toHaveLength(1)
  })

  it("retries a question-only draft once, publishes its highlighted TBDs, and asks once when finalizing", async () => {
    const task = "calling_notice"
    const draft = createJob(meetingId, { task, generationMode: "draft" }).job
    const ask = new MockHermes("no_output")
    ask.getRun = async (runId) => ({ run_id: runId, status: "completed", output: JSON.stringify({
      status: "needs_clarification", clarifications: ["회의 날짜를 알려주세요."],
    }) })
    await processNextJob(deps(ask))
    const retried = getJob(meetingId, draft.id)
    expect(retried).toMatchObject({ id: draft.id, status: "queued", draftRetry: true })
    const render = new MockHermes("no_output")
    const createRun = render.createRun.bind(render)
    render.createRun = async (args) => {
      expect((args as { instructions?: string }).instructions).toContain("The previous run ended without a DOCX.")
      const run = await createRun(args)
      await renderLikeHermes(args.input, "draft.docx", { ...CALLING_NOTICE_TEST_DATA, meeting_kind: "==TBD==" })
      return run
    }
    render.getRun = ask.getRun
    await processNextJob(deps(render))
    expect(render.keys[0]).not.toBe(ask.keys[0])
    expect(getJob(meetingId, draft.id).status).toBe("succeeded")
    const [doc] = listDocuments(meetingId)
    expect(doc.generationMode).toBe("draft")
    expect(doc.checks.reviewItems?.some((item) => /\bTBD\b/.test(item))).toBe(true)
    const downloaded = await artifactDownload(req(`/api/meetings/${meetingId}/artifacts/${doc.id}/download`), ctx({ meetingId, artifactId: doc.id }))
    expect(new PizZip(Buffer.from(await downloaded.arrayBuffer())).file("word/document.xml")?.asText()).toMatch(/w:highlight w:val="yellow"/)

    const finalRequest = { task, generationMode: "final", parentJobId: draft.id }
    const final = createJob(meetingId, finalRequest).job
    await processNextJob(deps(ask))
    expect(getJob(meetingId, final.id).status).toBe("needs_clarification")
    expect(request(final.id).previous.map(({ name }) => name)).toEqual(["draft.docx"])
    expect(createJob(meetingId, finalRequest)).toMatchObject({ deduplicated: true, job: { id: final.id } })
    const follow = createJob(meetingId, { task, parentJobId: final.id, resume: [
      { interruptId: `${final.id}:clarification`, status: "resolved", payload: "날짜는 미정입니다." },
    ] }).job
    const deleteSource = await artifactDelete(req(`/api/meetings/${meetingId}/artifacts/${doc.id}`, { method: "DELETE" }), ctx({ meetingId, artifactId: doc.id }))
    expect(deleteSource.status).toBe(409)
    await processNextJob(deps(ask))
    expect(request(follow.id).previous.map(({ name }) => name)).toEqual(["draft.docx"])
    expect(getJob(meetingId, follow.id)).toMatchObject({ generationMode: "final", status: "failed", error: expect.stringContaining("회의 날짜를 알려주세요.") })
    expect(listDocuments(meetingId).map(({ id }) => id)).toEqual([doc.id])
    const overview = await jobsGet(req(`/api/meetings/${meetingId}/agent-jobs`), ctx({ meetingId }))
    expect((await overview.json()).pendingClarifications).toEqual([])
  })

  it("cancels queued jobs immediately and running jobs via Hermes stop", async () => {
    const q = createJob(meetingId, { task: "calling_notice", instruction: "cancel me" }).job
    expect(requestCancel(meetingId, q.id).status).toBe("cancelled")
    const r = createJob(meetingId, { task: "calling_notice", instruction: "running cancel" }).job
    const m = new MockHermes("hang")
    let n = 0
    await processNextJob(deps(m, { sleep: async () => { if (++n === 2) requestCancel(meetingId, r.id) } }))
    const j = getJob(meetingId, r.id)
    expect(m.stops).toHaveLength(1)
    expect(j.status).toBe("cancelled")
  })

  it("times out a hanging run, stops it and marks failed", async () => {
    const { job } = createJob(meetingId, { task: "calling_notice", instruction: "slow" }, { timeoutSeconds: 1 })
    getDb().prepare("UPDATE agent_jobs SET started_at = ? WHERE id = ?").run(new Date(Date.now() - 5000).toISOString(), job.id)
    const m = new MockHermes("hang")
    await processNextJob(deps(m))
    const j = getJob(meetingId, job.id)
    expect(j.status).toBe("failed")
    expect(j.error).toMatch(/시간 초과/)
    expect(m.stops).toHaveLength(1)
  })

  it("restart reconciliation: polls known runs, resubmits unsubmitted ones with the SAME idempotency key, 404 → unknown_execution; unknown blocks re-requests until acknowledged", async () => {
    const m = new MockHermes()
    // (1) run id 기록 후 worker 사망
    const a = createJob(meetingId, { task: "calling_notice", instruction: "A" }).job
    const template = stageTemplate("calling_notice")
    const input = buildInput({ jobId: a.id, task: "calling_notice", instruction: "A", meeting: {}, inputs: [], previous: [], template: { name: template.fileName, path: template.absPath }, outputDir: outputDir(a.id) })
    const run = await m.createRun({ input, idempotencyKey: a.idempotencyKey })
    getDb().prepare("UPDATE agent_jobs SET status='running', hermes_run_id=?, lease_owner='dead', lease_expires_at=?, started_at=? WHERE id=?").run(run.runId, new Date(Date.now() - 1000).toISOString(), new Date().toISOString(), a.id)
    // (2) 제출 응답 전 worker 사망
    const b = createJob(meetingId, { task: "calling_notice", instruction: "B" }).job
    getDb().prepare("UPDATE agent_jobs SET status='running', lease_owner='dead', lease_expires_at=?, started_at=? WHERE id=?").run(new Date(Date.now() - 1000).toISOString(), new Date().toISOString(), b.id)
    // (3) Hermes가 모르는 run
    const c = createJob(meetingId, { task: "calling_notice", instruction: "C" }).job
    getDb().prepare("UPDATE agent_jobs SET status='running', hermes_run_id='run_doesnotexist000', lease_owner='dead', lease_expires_at=?, started_at=? WHERE id=?").run(new Date(Date.now() - 1000).toISOString(), new Date().toISOString(), c.id)
    const keysBefore = m.keys.length
    const reconciled = await reconcileRunning(deps(m, { workerId: "w-new" }))
    expect(reconciled.sort()).toEqual([a.id, b.id, c.id].sort())
    expect(getJob(meetingId, a.id).status).toBe("succeeded")
    expect(m.keys.slice(keysBefore)).toEqual([b.idempotencyKey])
    expect(getJob(meetingId, b.id).status).toBe("succeeded")
    expect(getJob(meetingId, c.id).status).toBe("unknown_execution")
    expect(() => createJob(meetingId, { task: "calling_notice", instruction: "C" })).toThrow(/unknown_execution/)
    acknowledgeUnknown(meetingId, c.id)
    expect(createJob(meetingId, { task: "calling_notice", instruction: "C" }).deduplicated).toBe(false)
  })

  it("deletes inputs and generated documents (files too), but not while a queued/running job uses them", async () => {
    const up = await upload("TEST 삭제.txt", new TextEncoder().encode("TEST DATA"))
    const input = (await up.json()).inputs[0]
    const done = createJob(meetingId, { task: "calling_notice", instruction: "삭제 테스트", inputIds: [input.id] }).job
    await processNextJob(deps(new MockHermes()))
    const artifact = getJob(meetingId, done.id).artifacts[0]
    const inputPath = getDb().prepare("SELECT stored_rel_path FROM meeting_inputs WHERE id = ?").get(input.id) as { stored_rel_path: string }
    const artifactPath = getDb().prepare("SELECT stored_rel_path FROM agent_artifacts WHERE id = ?").get(artifact.id) as { stored_rel_path: string }
    const pending = createJob(meetingId, { task: "meeting_minutes", instruction: "대기", inputIds: [input.id], artifactIds: [artifact.id] }).job
    expect((await inputDelete(req(`/api/meetings/${meetingId}/inputs/${input.id}`, { method: "DELETE" }), ctx({ meetingId, inputId: input.id }))).status).toBe(409)
    expect((await artifactDelete(req(`/api/meetings/${meetingId}/artifacts/${artifact.id}`, { method: "DELETE" }), ctx({ meetingId, artifactId: artifact.id }))).status).toBe(409)
    requestCancel(meetingId, pending.id)
    expect((await inputDelete(req(`/api/meetings/${meetingId}/inputs/${input.id}`, { method: "DELETE" }), ctx({ meetingId, inputId: input.id }))).status).toBe(200)
    expect((await artifactDelete(req(`/api/meetings/${meetingId}/artifacts/${artifact.id}`, { method: "DELETE" }), ctx({ meetingId, artifactId: artifact.id }))).status).toBe(200)
    expect(listInputs(meetingId).map((i) => i.id)).not.toContain(input.id)
    expect(listDocuments(meetingId).map((d) => d.id)).not.toContain(artifact.id)
    expect(existsSync(`${process.env.MEETING_WORKFLOW_DATA_DIR}/${inputPath.stored_rel_path}`)).toBe(false)
    expect(existsSync(`${process.env.MEETING_WORKFLOW_DATA_DIR}/${artifactPath.stored_rel_path}`)).toBe(false)
    expect((await inputDelete(req(`/api/meetings/${meetingId}/inputs/${input.id}`, { method: "DELETE" }), ctx({ meetingId, inputId: input.id }))).status).toBe(404)
    const other = await createMeetingRoute(req("/api/meetings", { method: "POST", body: { name: "다른 회의" } }), ctx({}))
    const otherId = (await other.json()).meeting.id
    const foreign = (await (await upload("TEST 남의 것.txt", new TextEncoder().encode("TEST"))).json()).inputs[0]
    expect((await inputDelete(req(`/api/meetings/${otherId}/inputs/${foreign.id}`, { method: "DELETE" }), ctx({ meetingId: otherId, inputId: foreign.id }))).status).toBe(404)
  })

  it("fails honestly when Hermes is not configured", async () => {
    const { job } = createJob(meetingId, { task: "calling_notice", instruction: "x" })
    await processNextJob({ client: null, clientProblem: "MEETING_WORKFLOW_HERMES_BASE_URL 미설정", workerId: "w" })
    expect(getJob(meetingId, job.id).error).toMatch(/미설정/)
  })

  it("inherits meeting reasoningEffort, distinguishes requests with different efforts, validates invalid efforts, and forwards to createRun", async () => {
    updateMeeting(meetingId, { reasoningEffort: "medium" }, 1)
    const resMedium = await jobsPost(req(`/api/meetings/${meetingId}/agent-jobs`, { method: "POST", body: { task: "meeting_minutes", instruction: "x" } }), ctx({ meetingId }))
    expect(resMedium.status).toBe(201)
    const jobMedium = (await resMedium.json()).job
    expect(jobMedium.reasoningEffort).toBe("medium")

    const resHigh = await jobsPost(req(`/api/meetings/${meetingId}/agent-jobs`, { method: "POST", body: { task: "meeting_minutes", instruction: "x", reasoningEffort: "high" } }), ctx({ meetingId }))
    expect(resHigh.status).toBe(201)
    const jobHigh = (await resHigh.json()).job
    expect(jobHigh.id).not.toBe(jobMedium.id)

    const resBad = await jobsPost(req(`/api/meetings/${meetingId}/agent-jobs`, { method: "POST", body: { task: "meeting_minutes", instruction: "x", reasoningEffort: "extreme" } }), ctx({ meetingId }))
    expect(resBad.status).toBe(400)

    const m = new MockHermes("render_ok")
    const seenEfforts: Array<string | undefined> = []
    const origCreateRun = m.createRun.bind(m)
    m.createRun = async (a: { input: string; idempotencyKey: string; model?: string; provider?: string; reasoningEffort?: string }) => {
      seenEfforts.push(a.reasoningEffort)
      return origCreateRun(a)
    }
    await processNextJob(deps(m))
    await processNextJob(deps(m))
    expect(seenEfforts).toEqual(["medium", "high"])
  })

  it("deletes finished job history via API, cleans up its artifacts/files, re-links child jobs, and rejects active or foreign deletes", async () => {
    const parent = createJob(meetingId, { task: "calling_notice", instruction: "1차 요청" }).job
    expect((await jobDelete(req(`/api/meetings/${meetingId}/agent-jobs/${parent.id}`, { method: "DELETE" }), ctx({ meetingId, jobId: parent.id }))).status).toBe(409)

    await processNextJob(deps(new MockHermes("render_ok")))
    const doneParent = getJob(meetingId, parent.id)
    expect(doneParent.artifacts).toHaveLength(1)
    const artifactId = doneParent.artifacts[0].id

    const child = createJob(meetingId, { task: "calling_notice", instruction: "추가 요청", parentJobId: parent.id }).job
    await processNextJob(deps(new MockHermes("render_ok")))
    expect(getJob(meetingId, child.id).parentJobId).toBe(parent.id)

    const other = await createMeetingRoute(req("/api/meetings", { method: "POST", body: { name: "타 회의" } }), ctx({}))
    const otherId = (await other.json()).meeting.id
    expect((await jobDelete(req(`/api/meetings/${otherId}/agent-jobs/${parent.id}`, { method: "DELETE" }), ctx({ meetingId: otherId, jobId: parent.id }))).status).toBe(404)

    const res = await jobDelete(req(`/api/meetings/${meetingId}/agent-jobs/${parent.id}`, { method: "DELETE" }), ctx({ meetingId, jobId: parent.id }))
    expect(res.status).toBe(200)
    expect(() => getJob(meetingId, parent.id)).toThrow(/작업을 찾을 수 없습니다/)
    expect(listDocuments(meetingId).some((a) => a.id === artifactId)).toBe(false)
    expect(getJob(meetingId, child.id).parentJobId).toBeNull()
  })
})

describe("input upload guards", () => {
  it.each([
    ["evil.exe", new Uint8Array([77, 90, 0, 0])],
    ["fake.pdf", new TextEncoder().encode("not a pdf")],
    ["fake.xlsx", new TextEncoder().encode("PK not really")],
    ["bin.txt", new Uint8Array([65, 0, 66])],
  ])("rejects %s", async (name, bytes) => {
    expect((await upload(name, bytes)).status).toBe(400)
  })
  it("accepts twenty small files in one upload and rejects an invalid batch without partial storage", async () => {
    const invalid = new FormData()
    invalid.append("files", new File(["TEST"], "first.txt"))
    invalid.append("files", new File(["not a pdf"], "bad.pdf"))
    const bad = await inputsPost(req(`/api/meetings/${meetingId}/inputs`, { method: "POST", form: invalid }), ctx({ meetingId }))
    expect(bad.status).toBe(400)
    expect(listInputs(meetingId)).toHaveLength(0)
    const form = new FormData()
    for (let i = 0; i < 20; i++) form.append("files", new File([`TEST ${i}`], `input-${i}.txt`))
    const uploaded = await inputsPost(req(`/api/meetings/${meetingId}/inputs`, { method: "POST", form }), ctx({ meetingId }))
    expect(uploaded.status).toBe(201)
    expect((await uploaded.json()).inputs).toHaveLength(20)
  })

  it("stores uploads under server UUID names regardless of the client filename", async () => {
    const res = await upload("../../../../etc/passwd.txt", new TextEncoder().encode("TEST DATA"))
    expect(res.status).toBe(201)
    const input = (await res.json()).inputs[0]
    expect(input.originalName).toBe("passwd.txt")
    const row = getDb().prepare("SELECT stored_rel_path FROM meeting_inputs WHERE id = ?").get(input.id) as { stored_rel_path: string }
    expect(row.stored_rel_path).toBe(`inputs/${meetingId}/${input.id}.txt`)
  })
})
