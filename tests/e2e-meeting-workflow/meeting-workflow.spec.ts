import { readFileSync } from "node:fs"

import { expect, test } from "@playwright/test"

import type { HermesClient } from "../../lib/meeting-workflow/agent/hermes.ts"
import { processNextJob } from "../../lib/meeting-workflow/agent/jobs.ts"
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
  await expect(page.getByText("Draft Agenda 수동 입력")).toHaveCount(0)
  await page.getByLabel("파일 첨부", { exact: true }).setInputFiles({ name: "회의자료.txt", mimeType: "text/plain", buffer: Buffer.from("TEST DATA: meeting notes") })
  await expect(page.getByRole("status").filter({ hasText: "파일을 첨부했습니다" })).toBeVisible()
  await page.getByLabel("프롬프트", { exact: true }).fill("자료를 읽고 Calling Notice를 만들어 주세요. 부족한 정보는 물어보세요.")
  await page.getByRole("button", { name: "문서 생성", exact: true }).click()
  await expect(page.getByTestId("job").first()).toHaveAttribute("data-status", "queued")
  let jobId = ""
  let context: ReturnType<typeof parseRunInput>
  const mock = (render: boolean) => ({
    baseUrl: "http://127.0.0.1:1",
    createRun: async ({ input }: { input: string }) => {
      jobId = input.match(/job_id: (\S+)/)![1]
      context = parseRunInput(input)
      if (render) await renderLikeHermes(input, "notice.docx")
      return { runId: "run_browsermock123456", replayed: false }
    },
    getRun: async () => ({ run_id: "run_browsermock123456", status: "completed", output: render ? "문서를 만들었습니다." : "등록 마감일을 알려주세요." }),
  }) as unknown as HermesClient
  await processNextJob({ client: mock(false), workerId: "browser-test" })
  expect(context!.inputs).toHaveLength(1)
  await expect(page.getByText("등록 마감일을 알려주세요.", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "수정·추가 요청" }).first().click()
  await page.getByLabel("프롬프트", { exact: true }).fill("등록 마감일은 2027년 5월 24일입니다. 문서를 만들어 주세요.")
  await page.getByRole("button", { name: "이어서 요청", exact: true }).click()
  await expect(page.getByTestId("job").first()).toHaveAttribute("data-status", "queued")
  await processNextJob({ client: mock(true), workerId: "browser-test" })
  const files = page.getByRole("region", { name: "생성 문서", exact: true })
  const file = files.getByRole("link", { name: "notice.docx", exact: true })
  await expect(file).toBeVisible()
  const [download] = await Promise.all([page.waitForEvent("download"), file.click()])
  const downloaded = await download.path()
  expect(docxText(readFileSync(downloaded!)).join("\n")).toContain("Calling notice")
  await page.reload()
  await expect(files.getByRole("link", { name: "notice.docx", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Final Agenda", exact: true }).click()
  await expect(page.getByRole("group", { name: "이전 문서 첨부" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "문서 생성", exact: true })).toBeDisabled()
  await page.getByLabel("1. WG 문서 목록 (CSV)").setInputFiles({ name: "wg.csv", mimeType: "text/csv", buffer: Buffer.from("N number,Title\n612,TEST DATA WG doc\n") })
  await expect(page.getByTestId("final-agenda-lists").getByRole("link", { name: "wg.csv" })).toBeVisible()
  await page.getByLabel("2. SC 문서 목록 (CSV)").setInputFiles({ name: "sc.csv", mimeType: "text/csv", buffer: Buffer.from("N number,Title\n18900,TEST DATA SC doc\n") })
  await expect(page.getByTestId("final-agenda-lists").getByRole("link", { name: "sc.csv" })).toBeVisible()
  await page.getByRole("button", { name: "문서 생성", exact: true }).click()
  await expect(page.getByTestId("job").first()).toHaveAttribute("data-status", "queued")
  await processNextJob({ client: mock(true), workerId: "browser-test" })
  expect(context!.previous).toHaveLength(0)
  await expect(files.getByRole("link", { name: "notice.docx", exact: true })).toBeVisible()
  const documents = files.getByRole("listitem")
  const before = await documents.count()
  page.once("dialog", (d) => void d.accept())
  await documents.first().getByRole("button", { name: /삭제$/ }).click()
  await expect(documents).toHaveCount(before - 1)
  for (const label of ["Draft Agenda", "Recommendations", "Resolutions"]) {
    await page.getByRole("button", { name: label, exact: true }).click()
    await expect(page.getByLabel("프롬프트", { exact: true })).not.toHaveValue("")
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1)
  await page.goto("/meetings")
  await expect(page.getByRole("link", { name, exact: true })).toBeVisible()
})
