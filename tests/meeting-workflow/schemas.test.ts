import { beforeEach, describe, expect, it } from "vitest"

import { getDb, closeDb } from "../../lib/meeting-workflow/db.ts"
import { emptyMeetingInput } from "../../lib/meeting-workflow/schemas.ts"
import { createMeeting, getMeeting, listMeetings, updateMeeting } from "../../lib/meeting-workflow/service.ts"
import { freshDataDir, TEST_MEETING } from "./helpers.ts"

beforeEach(() => freshDataDir())

describe("meeting management without document rules", () => {
  it("starts with only a name and stores free-form meeting notes", () => {
    const empty = emptyMeetingInput()
    expect(empty.startTime).toBe("09:00")
    expect(empty.endTime).toBe("18:00")
    const meeting = createMeeting({ name: "회의" })
    expect(meeting.startTime).toBe("09:00")
    expect(meeting.endTime).toBe("18:00")
    expect(meeting.notes).toBe("")
    const cleared = createMeeting({ name: "빈 시간 회의", startTime: "", endTime: "" })
    expect(cleared.startTime).toBe("")
    expect(cleared.endTime).toBe("")
    const updated = updateMeeting(meeting.id, { name: "수정 회의", notes: "문서번호와 일정은 첨부 자료 참고" }, 1)
    expect(updated.version).toBe(2)
    expect(getMeeting(meeting.id).notes).toContain("첨부 자료")
    expect(listMeetings()[0].name).toBe("수정 회의")
    expect(() => updateMeeting(meeting.id, { name: "충돌" }, 1)).toThrow(/먼저 수정/)
    expect(() => createMeeting({ name: " " })).toThrow()
  })
  it("migrates an existing database without dropping old records or requiring old document facts", () => {
    const db = getDb()
    db.prepare("INSERT INTO meetings VALUES (?, ?, 1, ?, ?)").run("legacy", JSON.stringify(TEST_MEETING), "2026-01-01", "2026-01-01")
    db.exec("DROP TRIGGER agent_jobs_prompt_immutable; ALTER TABLE agent_jobs DROP COLUMN artifact_ids; CREATE TRIGGER agent_jobs_prompt_immutable BEFORE UPDATE OF instruction ON agent_jobs BEGIN SELECT RAISE(ABORT, 'immutable'); END; DELETE FROM schema_migrations WHERE version = 4; CREATE TABLE agenda_drafts (data TEXT); INSERT INTO agenda_drafts VALUES ('archived');")
    closeDb()
    expect(getMeeting("legacy").name).toBe(TEST_MEETING.name)
    expect(getDb().prepare("SELECT data FROM agenda_drafts").get()).toEqual({ data: "archived" })
    expect(getDb().prepare("PRAGMA table_info(agent_jobs)").all().some((r) => r.name === "artifact_ids")).toBe(true)
    updateMeeting("legacy", { name: "이름만 변경" }, 1)
    const stored = getDb().prepare("SELECT data FROM meetings WHERE id='legacy'").get()!
    expect(JSON.parse(String(stored.data)).venue).toBe(TEST_MEETING.venue)
  })
})

describe("meeting details and saved timetable", () => {
  it("persists metadata, selected sessions and Zoom across reloads, and partial edits keep the timetable", () => {
    const id = "b2015224-9110-4b67-875b-9ad5d280873a"
    const meeting = createMeeting({ name: "시간표 테스트", committee: "SC 6", group: "WG 7", startDate: "2027-06-07", endDate: "2027-06-10", timezone: "Asia/Seoul", venue: "Test Hall", convenor: "TEST", zoomUrl: "https://zoom.example.invalid/test", agendaItems: [{ id, number: "8.1.1", title: "Project discussion" }], timetable: [{ date: "2027-06-07", session: "am1", enabled: true, start: "09:00", end: "10:30", agendaItemIds: [id], notes: "Opening discussion" }] })
    closeDb()
    expect(getMeeting(meeting.id)).toMatchObject({ venue: "Test Hall", zoomUrl: "https://zoom.example.invalid/test", timetable: [{ start: "09:00", agendaItemIds: [id], group: "" }] })
    const grouped = updateMeeting(meeting.id, { timetable: [{ ...meeting.timetable[0], group: "WG 1 & WG 7 Joint meeting" }] }, 1)
    closeDb()
    expect(getMeeting(grouped.id).timetable[0].group).toBe("WG 1 & WG 7 Joint meeting")
    updateMeeting(meeting.id, { name: "회의명 변경" }, 2)
    expect(getMeeting(meeting.id).timetable).toHaveLength(1)
    const changed = updateMeeting(meeting.id, { timetable: [{ ...meeting.timetable[0], start: "09:30" }] }, 3)
    closeDb()
    expect(getMeeting(changed.id).timetable[0].start).toBe("09:30")
    expect(() => updateMeeting(meeting.id, { notes: "stale" }, 3)).toThrow(/먼저 수정/)
  })
  it("rejects broken dates, time ranges, invalid links and missing agenda references", () => {
    expect(() => createMeeting({ name: "x", startDate: "2027-02-30" })).toThrow()
    expect(() => createMeeting({ name: "x", startDate: "2027-06-08", endDate: "2027-06-07" })).toThrow()
    expect(() => createMeeting({ name: "x", zoomUrl: "javascript:alert(1)" })).toThrow()
    const slot = { date: "2027-06-07", session: "am1", enabled: true, start: "10:00", end: "09:00", agendaItemIds: [], notes: "" }
    expect(() => createMeeting({ name: "x", timetable: [slot] })).toThrow()
    expect(() => createMeeting({ name: "x", timetable: [{ ...slot, end: "11:00", agendaItemIds: ["b2015224-9110-4b67-875b-9ad5d280873a"] }] })).toThrow()
  })
})
