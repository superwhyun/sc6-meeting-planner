import { describe, expect, it } from "vitest"

import { trimXlsx } from "../../lib/meeting-workflow/xlsx-trim.ts"
import { readXlsx } from "../../lib/meeting-workflow/xlsx.ts"
import { buildWorkbook, type FixtureSheet } from "./fixtures/workbook.ts"

describe("xlsx upload trimming", () => {
  it("drops rows without values and keeps data rows with their original row numbers", () => {
    const blank = Array.from({ length: 6 }, () => "")
    const bytes = buildWorkbook([
      { name: "Timetable", rows: [["Date", "Group"], ...Array.from({ length: 500 }, () => blank), ["2027-06-07", "WG 7"], ...Array.from({ length: 300 }, () => blank)] as FixtureSheet["rows"] },
      { name: "Clean", rows: [["A"], ["B"]] },
    ])
    const before = readXlsx(bytes)[0].rows.length
    const { bytes: trimmed, removed } = trimXlsx(bytes)
    expect(removed).toBe(800)
    expect(trimmed.length).toBeLessThan(bytes.length)
    const sheets = readXlsx(trimmed)
    expect(before).toBeGreaterThan(800)
    expect(sheets[0].rows.filter((r) => r.some((v) => v !== null && v !== "")).length).toBe(2)
    expect(sheets[0].rows[501]?.slice(0, 2)).toEqual(["2027-06-07", "WG 7"])
    expect(sheets[1].rows.map((r) => r[0])).toEqual(["A", "B"])
  })

  it("returns the original bytes when nothing is empty", () => {
    const bytes = buildWorkbook([{ name: "S", rows: [["x"], ["y"]] }])
    const r = trimXlsx(bytes)
    expect(r.removed).toBe(0)
    expect(r.bytes).toBe(bytes)
  })
})
