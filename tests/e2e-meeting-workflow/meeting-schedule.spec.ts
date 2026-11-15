import { expect, test } from "@playwright/test"

test("meeting model persists; date columns and session rows use select-then-edit dialogs", async ({ page }, info) => {
  await page.route("**/api/hermes/models", (route) => route.fulfill({ json: { defaultProvider: "spark", defaultModel: "Model-A", options: [{ provider: "spark", model: "Model-A", label: "Spark / Model-A" }, { provider: "spark", model: "Model-B", label: "Spark / Model-B" }] } }))
  const name = `TEST schedule ${info.project.name} ${Date.now()}`
  await page.goto("/meetings")
  await page.getByRole("button", { name: "새 회의", exact: true }).click()
  await page.getByLabel("회의명", { exact: true }).fill(name)
  await page.getByLabel("문서 생성 모델", { exact: true }).selectOption(JSON.stringify(["spark", "Model-A"]))
  await page.getByRole("button", { name: "회의 만들기", exact: true }).click()
  await expect(page.getByTestId("meeting-title")).toHaveText(name)
  await expect(page.getByRole("table", { name: "회의 시간표", exact: true })).toHaveCount(0)
  await page.getByRole("button", { name: "회의 정보", exact: true }).click()
  await expect(page.getByLabel("문서 생성 모델", { exact: true })).toHaveValue(JSON.stringify(["spark", "Model-A"]))
  await page.getByLabel("문서 생성 모델", { exact: true }).selectOption(JSON.stringify(["spark", "Model-B"]))
  await page.getByLabel("시작일", { exact: true }).fill("2027-06-07")
  await page.getByLabel("종료일", { exact: true }).fill("2027-06-08")
  await page.getByLabel("시간대", { exact: true }).fill("Asia/Seoul")
  await page.getByRole("button", { name: "저장", exact: true }).click()
  await expect(page.getByRole("table", { name: "회의 시간표", exact: true })).toHaveCount(0)
  await page.getByRole("button", { name: "회의 정보", exact: true }).click()
  await page.getByRole("button", { name: "시간표·Zoom", exact: true }).click()
  await expect(page.getByRole("table", { name: "회의 시간표", exact: true })).toBeVisible()
  await expect(page.getByText("모델: spark / Model-B", { exact: true })).toBeVisible()
  const table = page.getByRole("table", { name: "회의 시간표", exact: true })
  await expect(table.getByRole("columnheader").nth(1)).toContainText("06.07")
  await expect(table.getByRole("columnheader").nth(1)).toContainText("(월)")
  await expect(table.getByRole("columnheader").nth(2)).toContainText("(화)")
  await expect(table.getByRole("rowheader")).toHaveText(["오전 1", "오전 2", "오후 1", "오후 2"])
  await expect(table.locator('input[type="time"]')).toHaveCount(0)
  const morning = page.getByRole("button", { name: "2027-06-07 오전 1 선택", exact: true })
  const afternoon = page.getByRole("button", { name: "2027-06-07 오후 2 선택", exact: true })
  const morningEdit = page.getByRole("button", { name: "2027-06-07 오전 1 수정", exact: true })
  await expect(morningEdit).toHaveCount(0)
  await morning.click()
  await expect(morning).toHaveAttribute("aria-pressed", "true")
  await morningEdit.click()
  const dialog = page.getByRole("dialog", { name: "세션 수정", exact: true })
  await dialog.getByLabel("시작", { exact: true }).fill("08:30")
  await dialog.getByRole("button", { name: "취소", exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(morning).toContainText("09:00–10:30")
  await expect(page.getByRole("button", { name: "닫기", exact: true })).toBeEnabled()
  await page.getByText("Zoom·안건 목록 관리", { exact: true }).click()
  await page.getByLabel("Zoom·온라인 회의 링크", { exact: true }).fill("https://zoom.example.invalid/test")
  await page.getByRole("button", { name: "안건 추가", exact: true }).click()
  await page.getByRole("textbox", { name: "안건 번호 1", exact: true }).fill("8.1.1")
  await page.getByRole("textbox", { name: "안건 제목 1", exact: true }).fill("Project discussion")
  await page.getByRole("button", { name: "안건 추가", exact: true }).click()
  await page.getByRole("textbox", { name: "안건 번호 2", exact: true }).fill("6")
  await page.getByRole("textbox", { name: "안건 제목 2", exact: true }).fill("Liaison reports")
  await morningEdit.click()
  await dialog.getByRole("checkbox", { name: "8.1.1 Project discussion", exact: true }).check()
  await dialog.getByRole("button", { name: "적용", exact: true }).click()
  await afternoon.click()
  await expect(morningEdit).toHaveCount(0)
  await page.getByRole("button", { name: "2027-06-07 오후 2 수정", exact: true }).click()
  await dialog.getByRole("checkbox", { name: "6 Liaison reports", exact: true }).check()
  await dialog.getByLabel("그룹", { exact: true }).fill("WG 1 & WG 7 Joint meeting")
  await dialog.getByLabel("추가 안건·메모", { exact: true }).fill("Closing discussion")
  await dialog.getByRole("button", { name: "적용", exact: true }).click()
  await expect(page.getByRole("button", { name: "기본 정보", exact: true })).toBeDisabled()
  await page.getByRole("button", { name: "시간표 저장", exact: true }).click()
  await page.reload()
  await expect(table).toHaveCount(0)
  await page.getByRole("button", { name: "회의 정보", exact: true }).click()
  await page.getByRole("button", { name: "시간표·Zoom", exact: true }).click()
  await expect(morning).toContainText("Project discussion")
  await expect(afternoon).toContainText("Liaison reports")
  await expect(afternoon).toContainText("Closing discussion")
  await morning.click()
  await morningEdit.click()
  await expect(dialog.getByRole("checkbox", { name: "8.1.1 Project discussion", exact: true })).toBeChecked()
  await dialog.getByLabel("시작", { exact: true }).fill("09:30")
  await dialog.getByRole("button", { name: "적용", exact: true }).click()
  await page.getByRole("button", { name: "시간표 저장", exact: true }).click()
  await page.reload()
  await expect(table).toHaveCount(0)
  await page.getByRole("button", { name: "회의 정보", exact: true }).click()
  await page.getByRole("button", { name: "시간표·Zoom", exact: true }).click()
  await expect(morning).toContainText("09:30–10:30")
  await page.getByRole("button", { name: "닫기", exact: true }).click()
  await expect(table).toHaveCount(0)
  await expect(page.getByRole("button", { name: "문서 생성", exact: true })).toBeEnabled()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
  const id = page.url().split("/").pop()
  const saved = await (await page.request.get(`/api/meetings/${id}`)).json()
  expect(saved.meeting.model).toBe("Model-B")
  expect(saved.meeting.modelProvider).toBe("spark")
  expect(saved.meeting.timetable).toHaveLength(8)
  expect(saved.meeting.timetable.filter((s: { enabled: boolean }) => s.enabled)).toHaveLength(2)
  expect(saved.meeting.timetable.find((s: { session: string; enabled: boolean }) => s.enabled && s.session === "pm2").group).toBe("WG 1 & WG 7 Joint meeting")
})

test("CSV upload registers contributions as draggable agenda items and supports edit dialog assignment", async ({ page }, testInfo) => {
  const created = await page.request.post("/api/meetings", {
    data: {
      name: `CSV Agenda Drag Drop ${Date.now()}`,
      startDate: "2027-06-07",
      endDate: "2027-06-08",
    },
  })
  expect(created.status()).toBe(201)
  const { meeting } = await created.json()

  await page.goto(`/meetings/${meeting.id}`)
  await page.getByRole("button", { name: "Final Agenda", exact: true }).click()

  const csv = [
    "N number,Title,Type,Link",
    "570,Calling Notice,Meeting,https://example.com/570",
    "579,Initial WD 25505-2,General,https://example.com/579",
    "590,Use case contribution,General,https://example.com/590",
  ].join("\n")

  await page.getByLabel("파일 첨부").setInputFiles({
    name: "contributions.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv, "utf8"),
  })

  await expect(page.getByText(/시간표 안건 2건 자동 등록/)).toBeVisible()

  await page.getByRole("button", { name: "회의 정보", exact: true }).click()
  await page.getByRole("button", { name: "시간표·Zoom", exact: true }).click()

  const chip579 = page.locator('[data-testid^="agenda-chip-"]').filter({ hasText: "N579" })
  const chip590 = page.locator('[data-testid^="agenda-chip-"]').filter({ hasText: "N590" })
  await expect(chip579).toBeVisible()
  await expect(chip590).toBeVisible()
  await expect(page.locator('[data-testid^="agenda-chip-"]')).toHaveCount(2)

  const am1Slot = page.getByTestId("slot-2027-06-07-am1")
  if (testInfo.project.name === "mobile") {
    const dataTransfer = await page.evaluateHandle(() => new DataTransfer())
    await chip579.dispatchEvent("dragstart", { dataTransfer })
    await am1Slot.dispatchEvent("dragover", { dataTransfer })
    await am1Slot.dispatchEvent("drop", { dataTransfer })
    await dataTransfer.dispose()
  } else {
    await chip579.dragTo(am1Slot)
  }

  const am1Select = page.getByRole("button", { name: "2027-06-07 오전 1 선택", exact: true })
  await expect(am1Select).toHaveAttribute("aria-pressed", "true")
  await expect(am1Select).toContainText("N579 Initial WD 25505-2")

  await page.getByRole("button", { name: "2027-06-07 오전 1 수정", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "세션 수정", exact: true })
  await expect(dialog).toBeVisible()
  await dialog.getByRole("checkbox", { name: "N590 Use case contribution", exact: true }).check()
  await dialog.getByRole("button", { name: "적용", exact: true }).click()
  await expect(am1Select).toContainText("N590 Use case contribution")

  await page.getByRole("button", { name: "시간표 저장", exact: true }).click()
  await expect(page.getByText("저장했습니다.", { exact: true })).toBeVisible()

  const saved = await (await page.request.get(`/api/meetings/${meeting.id}`)).json()
  expect(saved.meeting.agendaItems.map((i: { number: string }) => i.number)).toEqual(["N579", "N590"])
  const am1Saved = saved.meeting.timetable.find((s: { date: string; session: string }) => s.date === "2027-06-07" && s.session === "am1")
  expect(am1Saved?.enabled).toBe(true)
  expect(am1Saved?.agendaItemIds).toEqual(saved.meeting.agendaItems.map((i: { id: string }) => i.id))
})
