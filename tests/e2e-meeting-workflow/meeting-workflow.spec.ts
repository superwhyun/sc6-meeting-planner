import { readFileSync } from "node:fs"

import { expect, test } from "@playwright/test"

import type { HermesClient } from "../../lib/meeting-workflow/agent/hermes.ts"
import { processNextJob } from "../../lib/meeting-workflow/agent/jobs.ts"
import { extractTemplate } from "../../lib/meeting-workflow/filldoc-cli.ts"
import { docxText } from "../../lib/meeting-workflow/render.ts"
import { parseRunInput, renderLikeHermes } from "../meeting-workflow/hermes-double.ts"

// The UI/API/storage and filldoc CLI are real. Only the Hermes API is replaced.
// Run against an isolated server with the SAME MEETING_WORKFLOW_DATA_DIR as this test process.
test("meeting → files and prompt → Hermes question → follow-up → DOCX → next stage", async ({ page }, info) => {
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
  await page.getByRole("button", { name: "문서 생성", exact: true }).click()
  expect((await streamOpened).headers()["content-type"]).toContain("text/event-stream")
  await expect(page.getByTestId("job-progress")).toHaveAttribute("data-step", "queued")

  let context: ReturnType<typeof parseRunInput>
  let prompt = ""
  const date = "2027-05-24"
  const answer = `회의 날짜는 ${date}입니다.`
  const inputNames = ["WG document list (CSV) — wg.csv", "SC document list (CSV) — sc.csv"]
  const mock = (render: boolean) => ({
    baseUrl: "http://127.0.0.1:1",
    createRun: async ({ input, instructions }: { input: string; instructions: string }) => {
      context = parseRunInput(input)
      prompt = input
      expect(instructions).toContain('status "needs_clarification"')
      if (render) {
        const suppliedDate = input.split("User prompt:\n").at(-1)?.match(/\d{4}-\d{2}-\d{2}/)?.[0]
        const fields = await extractTemplate(process.cwd(), context.template) as Array<{ key: string; isLoop?: boolean }>
        const data = Object.fromEntries(fields.map((field) => [field.key, field.isLoop ? [] : "TEST DATA"]))
        await renderLikeHermes(input, "final-agenda.docx", {
          ...data,
          time_plan: [{ date: suppliedDate, session: "09:00–10:30", group: "WG 7", items: "Opening", notes: "" }],
        })
      }
      return { runId: "run_browsermock123456", replayed: false }
    },
    getRun: async () => ({
      run_id: "run_browsermock123456",
      status: "completed",
      output: render ? "문서를 만들었습니다." : JSON.stringify({
        status: "needs_clarification",
        summary_ko: "회의 날짜가 필요합니다.",
        clarifications: [{ question: "회의 날짜를 알려주세요." }],
      }),
    }),
  }) as unknown as HermesClient
  await processNextJob({ client: mock(false), workerId: "browser-test" })
  expect(context!.inputs.map(({ name }) => name)).toEqual(inputNames)
  const question = page.getByRole("form", { name: "Hermes 추가 질문" })
  await expect(question.getByText("회의 날짜를 알려주세요.", { exact: true })).toBeVisible()

  await page.reload()
  await page.getByRole("button", { name: "Final Agenda", exact: true }).click()
  await expect(question).toBeVisible()
  await expect(question.getByRole("button", { name: "답변하고 이어서 생성" })).toBeDisabled()
  await page.route("**/agent-jobs/*/events", (route) => route.fulfill({
    contentType: "text/event-stream",
    body: 'data: {"type":"RUN_STARTED","threadId":"missing-run-id"}\n\n',
  }), { times: 1 })
  const rejectedEvent = page.waitForEvent("console", (message) => message.text().includes("Hermes 작업 이벤트 형식 오류"))
  await question.getByLabel("Hermes에 보낼 답변").fill(answer)
  await question.getByRole("button", { name: "답변하고 이어서 생성" }).click()
  await expect(page.getByTestId("job-progress")).toHaveAttribute("data-step", "queued")
  await rejectedEvent
  await processNextJob({ client: mock(true), workerId: "browser-test" })
  expect(context!.inputs.map(({ name }) => name)).toEqual(inputNames)
  expect(context!.previous).toHaveLength(0)
  expect(prompt).toContain(answer)
  expect(prompt).toContain("회의 날짜를 알려주세요.")
  const files = page.getByRole("region", { name: "생성 문서", exact: true })
  const file = files.getByRole("link", { name: "final-agenda.docx", exact: true })
  await expect(file).toBeVisible()
  await expect(question).toHaveCount(0)
  const [download] = await Promise.all([page.waitForEvent("download"), file.click()])
  const downloaded = await download.path()
  expect(docxText(readFileSync(downloaded!)).join("\n")).toContain(date)
  const documents = files.getByRole("listitem")
  const before = await documents.count()
  page.once("dialog", (d) => void d.accept())
  await documents.first().getByRole("button", { name: /삭제$/ }).click()
  await expect(documents).toHaveCount(before - 1)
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
