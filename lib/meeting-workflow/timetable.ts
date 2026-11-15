import { SESSION_DEFAULTS, type MeetingInput, type TimetableSlot } from "./schemas.ts"

// Dates use UTC arithmetic so the browser and server build the same grid.
export function meetingDays(meeting: Pick<MeetingInput, "startDate" | "endDate">): string[] | null {
  if (!meeting.startDate) return []
  const start = Date.parse(`${meeting.startDate}T00:00:00Z`)
  const end = Date.parse(`${meeting.endDate || meeting.startDate}T00:00:00Z`)
  const count = Math.floor((end - start) / 86400000) + 1
  if (!Number.isFinite(count) || count < 1) return []
  if (count > 125) return null // Four slots/day; the saved timetable accepts at most 500 slots.
  return Array.from({ length: count }, (_, i) => new Date(start + i * 86400000).toISOString().slice(0, 10))
}

export function timetableGrid(meeting: Pick<MeetingInput, "startDate" | "endDate" | "timetable">): TimetableSlot[] {
  const days = meetingDays(meeting)
  if (!days?.length) return meeting.timetable
  const result = [...meeting.timetable]
  for (const date of days) for (const defaults of SESSION_DEFAULTS) {
    if (!result.some((s) => s.date === date && s.session === defaults.session)) result.push({ ...defaults, date, enabled: false, agendaItemIds: [], group: "", notes: "" })
  }
  return result
}
