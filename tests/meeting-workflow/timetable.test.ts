import { describe, expect, it } from "vitest"
import { meetingDays, timetableGrid } from "../../lib/meeting-workflow/timetable.ts"

describe("meeting-date timetable grid", () => {
  it("hides without a start date and creates four slots per saved meeting day", () => {
    expect(meetingDays({ startDate: "", endDate: "" })).toEqual([])
    expect(meetingDays({ startDate: "2027-06-07", endDate: "" })).toEqual(["2027-06-07"])
    const slots = timetableGrid({ startDate: "2027-06-07", endDate: "2027-06-08", timetable: [] })
    expect(slots).toHaveLength(8)
    expect(slots.map((s) => s.session)).toEqual(["am1", "am2", "pm1", "pm2", "am1", "am2", "pm1", "pm2"])
    expect(slots.every((s) => !s.enabled)).toBe(true)
  })
  it("retains edited slots and preserves old dates when the meeting range changes", () => {
    const original = timetableGrid({ startDate: "2027-06-07", endDate: "", timetable: [] })
    original[0] = { ...original[0], enabled: true, start: "09:30" }
    const changed = timetableGrid({ startDate: "2027-06-08", endDate: "", timetable: original })
    expect(changed).toHaveLength(8)
    expect(changed[0].start).toBe("09:30")
    expect(changed[0].enabled).toBe(true)
  })
})
