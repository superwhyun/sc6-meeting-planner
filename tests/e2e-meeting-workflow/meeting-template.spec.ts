import { readFileSync } from "node:fs"

import { expect, test } from "@playwright/test"

test("stage template can be downloaded and replaced with an edited file", async ({ page }, info) => {
  await page.goto("/meetings")
  await page.getByRole("button", { name: "새 회의", exact: true }).click()
  await page.getByLabel("회의명", { exact: true }).fill(`TEST template ${info.project.name} ${Date.now()}`)
  await page.getByRole("button", { name: "회의 만들기", exact: true }).click()
  await expect(page.getByTestId("meeting-title")).toBeVisible()
  await page.getByRole("button", { name: "Recommendations", exact: true }).click()
  const box = page.getByRole("group", { name: "지정 템플릿", exact: true })
  await expect(box.getByTestId("template-name")).toHaveText("wg-recommendations-workflow-v1.docx")
  await expect(box.getByRole("button", { name: "기본 템플릿으로 되돌리기" })).toHaveCount(0)

  const [download] = await Promise.all([page.waitForEvent("download"), box.getByRole("link", { name: "템플릿 다운로드" }).click()])
  expect(download.suggestedFilename()).toBe("wg-recommendations-workflow-v1.docx")
  const original = readFileSync((await download.path())!)
  expect(original.equals(readFileSync("template/meeting-workflow/wg-recommendations-workflow-v1.docx"))).toBe(true)

  try {
    await box.getByLabel("템플릿 파일", { exact: true }).setInputFiles({ name: "TEST notes.txt", mimeType: "text/plain", buffer: Buffer.from("TEST") })
    await expect(box.getByRole("status")).toContainText(".docx 파일만")
    await box.getByLabel("템플릿 파일", { exact: true }).setInputFiles({ name: "TEST edited recommendations.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: original })
    await expect(box.getByRole("status")).toContainText("템플릿을 교체했습니다")
    await expect(box.getByTestId("template-name")).toHaveText("TEST edited recommendations.docx")
    await page.getByRole("button", { name: "Resolutions", exact: true }).click()
    await expect(box.getByTestId("template-name")).not.toHaveText("TEST edited recommendations.docx")
    await page.getByRole("button", { name: "Recommendations", exact: true }).click()
    await expect(box.getByTestId("template-name")).toHaveText("TEST edited recommendations.docx")
    const [again] = await Promise.all([page.waitForEvent("download"), box.getByRole("link", { name: "템플릿 다운로드" }).click()])
    expect(again.suggestedFilename()).toBe("TEST edited recommendations.docx")
  } finally {
    await box.getByLabel("템플릿 파일", { exact: true }).setInputFiles({ name: "wg-recommendations-workflow-v1.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: original })
    await expect(box.getByTestId("template-name")).toHaveText("wg-recommendations-workflow-v1.docx")
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
})
