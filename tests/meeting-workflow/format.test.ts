import { describe, expect, it } from "vitest"

import { formatLocalDateTime } from "../../lib/meeting-workflow/format.ts"

describe("formatLocalDateTime", () => {
  it("converts UTC ISO timestamps into the target timezone in YYYY-MM-DD HH:mm format", () => {
    expect(formatLocalDateTime("2026-11-14T08:25:31.123Z", "Asia/Seoul")).toBe("2026-11-14 17:25")
    expect(formatLocalDateTime("2026-11-14T15:05:00.000Z", "Asia/Seoul")).toBe("2026-11-15 00:05")
    expect(formatLocalDateTime("2026-11-14T08:25:31.123Z", "UTC")).toBe("2026-11-14 08:25")
  })

  it("handles empty or invalid values safely", () => {
    expect(formatLocalDateTime("")).toBe("")
    expect(formatLocalDateTime(null)).toBe("")
    expect(formatLocalDateTime(undefined)).toBe("")
    expect(formatLocalDateTime("not-a-date")).toBe("not-a-date")
  })
})
