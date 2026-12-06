import { readFileSync } from "node:fs"

import { expect, test } from "@playwright/test"

import type { HermesClient } from "../../lib/meeting-workflow/agent/hermes.ts"
import { createJob, processNextJob } from "../../lib/meeting-workflow/agent/jobs.ts"
import { extractTemplate } from "../../lib/meeting-workflow/filldoc-cli.ts"
import { docxText } from "../../lib/meeting-workflow/render.ts"
import { syncWorkItemsFromSheet } from "../../lib/meeting-workflow/work-items.ts"
import { parseRunInput, renderLikeHermes } from "../meeting-workflow/hermes-double.ts"
import { CALLING_NOTICE_TEST_DATA } from "../meeting-workflow/fixtures/calling-notice-data.ts"

// The UI/API/storage and filldoc CLI are real. Only the Hermes API is replaced.
// Run against an isolated server with the SAME MEETING_WORKFLOW_DATA_DIR as this test process.
test("one generation produces a downloadable DOCX and its review items", async ({ page }, info) => {
  test.skip(!process.env.MEETING_WORKFLOW_DATA_DIR, "An isolated shared data directory is required")
  const name = `회의 ${info.project.name} ${Date.now()}`
  await page.goto("/meetings")
  await page.getByRole("button", { name: "새 회의", exact: true }).click()
  await page.getByLabel("회의명", { exact: true }).fill(name)
  await page.getByRole("button", { name: "회의 만들기" }).click()
  await expect(page.getByTestId("meeting-title")).toHaveText(name)
  await page.getByRole("button", { name: "Final Agenda", exact: true }).click()
  await expect(page.getByRole("button", { name: "문서 생성", exact: true })).toBeDisabled()
  await page.getByLabel("1. WG 문서 목록 (CSV)").setInputFiles({ name: "wg.csv", mimeType: "text/csv", buffer: Buffer.from("N number,Title\n612,TEST DATA WG doc\n") })
  await expect(page.getByTestId("final-agenda-lists").getByRole("link", { name: "wg.csv" })).toBeVisible()
  await page.getByLabel("2. SC 문서 목록 (CSV)").setInputFiles({ name: "sc.csv", mimeType: "text/csv", buffer: Buffer.from("N number,Title\n18900,TEST DATA SC doc\n") })
  await expect(page.getByTestId("final-agenda-lists").getByRole("link", { name: "sc.csv" })).toBeVisible()

  const streamOpened = page.waitForResponse((response) => response.url().endsWith("/events") && response.ok())
  const jobsPath = `/api${new URL(page.url()).pathname}/agent-jobs`
  const generationRequest = page.waitForResponse((response) => response.url().endsWith(jobsPath) && response.request().method() === "POST")
  await page.getByRole("button", { name: "문서 생성", exact: true }).click()
  const { job } = await (await generationRequest).json()
  expect((await streamOpened).headers()["content-type"]).toContain("text/event-stream")
  await expect(page.getByTestId("job-progress")).toHaveAttribute("data-step", "queued")

  let submissions = 0
  const client = {
    baseUrl: "http://127.0.0.1:1",
    createRun: async ({ input, instructions }: { input: string; instructions: string }) => {
      submissions += 1
      const context = parseRunInput(input)
      expect(context.inputs.map(({ name }) => name)).toEqual(["WG document list (CSV) — wg.csv", "SC document list (CSV) — sc.csv"])
      expect(instructions).toContain("DRAFT MODE")
      const fields = await extractTemplate(process.cwd(), context.template) as Array<{ key: string; isLoop?: boolean }>
      const data = Object.fromEntries(fields.map((field) => [field.key, field.isLoop ? [] : "TEST DATA"]))
      await renderLikeHermes(input, "agenda.docx", {
        ...data,
        time_plan: [{ date: "==TBD==", session: "09:00–10:30", group: "WG 7", items: "Opening", notes: "" }],
      })
      return { runId: "run_browsermock123456", replayed: false }
    },
    getRun: async () => ({ run_id: "run_browsermock123456", status: "completed", output: "문서를 만들었습니다." }),
  } as unknown as HermesClient
  await processNextJob({ client, workerId: "browser-test" })
  const files = page.getByRole("region", { name: "생성 문서", exact: true })
  const file = files.getByRole("link", { name: "agenda.docx", exact: true })
  await expect(file).toBeVisible()
  await expect(files.getByText(/확인 필요 항목/)).toBeVisible()
  await expect(page.getByRole("form", { name: "Hermes 추가 질문" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "확정본 생성" })).toHaveCount(0)
  const oldButton = await page.request.post(jobsPath, { data: { task: "final_agenda", generationMode: "final", parentJobId: job.id } })
  expect(oldButton.status()).toBe(409)
  const [download] = await Promise.all([page.waitForEvent("download"), file.click()])
  expect(docxText(readFileSync((await download.path())!)).join("\n")).toContain("TBD")
  expect(await processNextJob({ client, workerId: "browser-test" })).toBeNull()
  expect(submissions).toBe(1)
  page.once("dialog", (d) => void d.accept())
  await files.getByRole("button", { name: "agenda.docx 삭제", exact: true }).click()
  await expect(file).toHaveCount(0)
  for (const label of ["Draft Agenda", "Recommendations", "Resolutions"]) {
    await page.getByRole("button", { name: label, exact: true }).click()
    const expand = page.getByRole("button", { name: "프롬프트 펼쳐 보기" })
    if (await expand.isVisible()) await expand.click()
    await expect(page.getByLabel("프롬프트", { exact: true })).not.toHaveValue("")
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1)
  await page.goto("/meetings")
  await expect(page.getByRole("link", { name, exact: true })).toBeVisible()
})

test("prior questions stay out of document creation after a disconnect and reload", async ({ page }) => {
  test.skip(!process.env.MEETING_WORKFLOW_DATA_DIR, "An isolated shared data directory is required")
  const meeting = await page.request.post("/api/meetings", { data: { name: "회의 추가 질문 검증" } })
  expect(meeting.status()).toBe(201)
  const meetingId = (await meeting.json()).meeting.id
  const jobsPath = `/api/meetings/${meetingId}/agent-jobs`
  const enqueueDraft = async (instruction: string) => {
    const response = await page.request.post(jobsPath, { data: { task: "calling_notice", instruction } })
    expect(response.status()).toBe(201)
    const { job } = await response.json()
    expect(job.generationMode).toBe("draft")
    return job.id as string
  }
  const ask = async (jobId: string, question: string) => {
    const runId = "run_browserquestion123456"
    const client = {
      baseUrl: "http://127.0.0.1:1",
      createRun: async () => ({ runId, replayed: false }),
      getRun: async () => ({ run_id: runId, status: "completed", output: JSON.stringify({
        status: "needs_clarification",
        clarifications: [question],
      }) }),
    } as unknown as HermesClient
    expect(await processNextJob({ client, workerId: "browser-test" })).toBe(jobId)
  }

  const legacy = createJob(meetingId, { task: "calling_notice", instruction: "이전 버전 요청" }).job
  await ask(legacy.id, "기본 화면에 표시하지 않을 이전 질문입니다.")
  const draftId = await enqueueDraft("질문 없이 초안 생성")
  const draftClient = (fileName: string) => ({
    baseUrl: "http://127.0.0.1:1",
    createRun: async ({ input }: { input: string }) => {
      await renderLikeHermes(input, fileName, CALLING_NOTICE_TEST_DATA)
      return { runId: "run_browserdraft123456", replayed: false }
    },
    getRun: async () => ({ run_id: "run_browserdraft123456", status: "completed", output: "초안을 만들었습니다." }),
  }) as unknown as HermesClient
  expect(await processNextJob({ client: draftClient("notice-draft.docx"), workerId: "browser-test" })).toBe(draftId)

  const earlierFinal = createJob(meetingId, { task: "calling_notice", instruction: "이전 확정본 요청", generationMode: "final", parentJobId: draftId }).job
  const earlierQuestion = "회의장 주소를 알려주세요."
  await ask(earlierFinal.id, earlierQuestion)
  await page.goto(`/meetings/${meetingId}`)
  const documents = page.getByRole("region", { name: "생성 문서", exact: true })
  const oldQuestions = page.getByText(/이전에 요청한 확정본 질문|회의장 주소를 알려주세요/)
  await expect(documents.getByRole("link", { name: "notice-draft.docx" })).toBeVisible()
  await expect(oldQuestions).toHaveCount(0)
  await expect(page.getByRole("form", { name: "Hermes 추가 질문" })).toHaveCount(0)

  await page.route("**/agent-jobs/*/events", (route) => route.abort())
  const newId = await enqueueDraft("새 문서 요청")
  await expect(page.getByTestId("job-progress")).toHaveAttribute("data-step", "queued")
  expect(await processNextJob({ client: draftClient("notice.docx"), workerId: "browser-test" })).toBe(newId)
  const file = documents.getByRole("link", { name: "notice.docx", exact: true })
  await expect(file).toBeVisible()
  await page.reload()
  await expect(file).toBeVisible()
  await expect(oldQuestions).toHaveCount(0)

  const { pendingClarifications } = await (await page.request.get(jobsPath)).json()
  expect(pendingClarifications).toEqual(expect.arrayContaining([expect.objectContaining({
    jobId: earlierFinal.id,
    clarification: expect.objectContaining({ message: earlierQuestion }),
  })]))
})

test("Resolutions uses the uploaded Recommendation even before Recommendations is generated", async ({ page }) => {
  test.skip(!process.env.MEETING_WORKFLOW_DATA_DIR, "An isolated shared data directory is required")
  const created = await page.request.post("/api/meetings", { data: { name: "수정 권고안 검증" } })
  expect(created.status()).toBe(201)
  const { meeting } = await created.json()
  const jobsPath = `/api/meetings/${meeting.id}/agent-jobs`
  await page.goto(`/meetings/${meeting.id}`)
  await page.getByRole("button", { name: "Resolutions", exact: true }).click()
  const generate = page.getByRole("button", { name: "문서 생성", exact: true })
  await expect(generate).toBeDisabled()
  await page.getByLabel("수정한 Recommendation (DOCX)").setInputFiles({
    name: "Edited Recommendation.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: readFileSync("template/meeting-workflow/wg-recommendations-workflow-v1.docx"),
  })
  const source = page.getByTestId("resolutions-source")
  const uploaded = source.getByRole("link", { name: "Edited Recommendation.docx" })
  await expect(uploaded).toBeVisible()
  const inputId = (await uploaded.getAttribute("href"))?.split("/").at(-2)
  expect(inputId).toBeTruthy()
  await page.reload()
  await page.getByRole("button", { name: "Resolutions", exact: true }).click()
  await expect(uploaded).toBeVisible()
  const queued = page.waitForResponse((response) => response.url().endsWith(jobsPath) && response.request().method() === "POST")
  await generate.click()
  const submission = await queued
  expect(submission.status()).toBe(201)
  const { job } = await submission.json()
  expect(job).toMatchObject({ task: "draft_resolutions", inputIds: [inputId], artifactIds: [] })
  expect((await page.request.post(`${jobsPath}/${job.id}/cancel`)).ok()).toBe(true)
  page.once("dialog", (dialog) => void dialog.accept())
  await source.getByRole("button", { name: "수정한 Recommendation 삭제" }).click()
  await expect(uploaded).toHaveCount(0)
  await expect(generate).toBeDisabled()
})

test("Meeting Minutes can exclude an OSD work item from output numbering", async ({ page }) => {
  test.skip(!process.env.MEETING_WORKFLOW_DATA_DIR, "An isolated shared data directory is required")
  const created = await page.request.post("/api/meetings", { data: {
    name: "OSD 결과문서 번호 검증", group: "WG 7", groupType: "WG", outputStartNo: "N604",
  } })
  expect(created.status()).toBe(201)
  const { meeting } = await created.json()
  const { items } = syncWorkItemsFromSheet(meeting.id, { fetcher: () => [
    ["Reference", "Document title", "Current stage"],
    ["ISO/IEC PWI 11111", "TEST OSD", "00.00"],
    ["ISO/IEC PWI 22222", "TEST Output", "00.00"],
  ] })
  for (const item of items) {
    const uploaded = await page.request.post(`/api/meetings/${meeting.id}/contributions`, { multipart: {
      workItemId: item.id,
      file: { name: "input.txt", mimeType: "text/plain", buffer: Buffer.from("TEST input") },
    } })
    expect(uploaded.status()).toBe(201)
  }
  await page.goto(`/meetings/${meeting.id}`)
  const selectMinutes = () => page.getByRole("button", { name: "Meeting Minutes", exact: true }).click()
  await selectMinutes()
  const exclude = page.getByRole("checkbox", { name: "PWI 11111 산출문서 번호 제외" })
  const nextNumber = page.getByLabel("PWI 22222 배정 결과문서 번호")
  await expect(nextNumber).toHaveText("N605")
  await exclude.check()
  await expect(page.getByLabel("PWI 11111 배정 결과문서 번호")).toHaveCount(0)
  await expect(nextNumber).toHaveText("N604")
  await expect(exclude).toBeEnabled()
  await page.reload()
  await selectMinutes()
  await expect(exclude).toBeChecked()
  await expect(nextNumber).toHaveText("N604")
  await exclude.uncheck()
  await expect(nextNumber).toHaveText("N605")
  await expect(exclude).toBeEnabled()
})
