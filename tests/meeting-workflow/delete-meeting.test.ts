import { existsSync, readdirSync } from "node:fs"
import path from "node:path"

import { beforeEach, describe, expect, it } from "vitest"

import { DELETE as deleteMeetingRoute } from "../../app/api/meetings/[meetingId]/route.ts"
import { addInput, createJob, deleteMeeting } from "../../lib/meeting-workflow/agent/jobs.ts"
import { getDb } from "../../lib/meeting-workflow/db.ts"
import { createMeeting, getMeeting, listMeetings } from "../../lib/meeting-workflow/service.ts"
import { ctx, freshDataDir, req, TEST_MEETING } from "./helpers.ts"

describe("Final Agenda document lists", () => {
  beforeEach(() => {
    freshDataDir()
  })

  it("requires exactly a WG list CSV and an SC list CSV", () => {
    const m = createMeeting(TEST_MEETING)
    const csv = (name: string) => addInput(m.id, name, new TextEncoder().encode("N number,Title\n1,TEST DATA\n")).id
    const txt = addInput(m.id, "notes.txt", new TextEncoder().encode("TEST DATA")).id
    expect(() => createJob(m.id, { task: "final_agenda", instruction: "x" })).toThrow(/WG 문서 목록 CSV와 SC 문서 목록 CSV/)
    expect(() => createJob(m.id, { task: "final_agenda", instruction: "x", inputIds: [csv("wg.csv")] })).toThrow(/WG 문서 목록 CSV와 SC 문서 목록 CSV/)
    expect(() => createJob(m.id, { task: "final_agenda", instruction: "x", inputIds: [csv("wg.csv"), txt] })).toThrow(/CSV 파일만/)
    expect(createJob(m.id, { task: "final_agenda", instruction: "x", inputIds: [csv("wg.csv"), csv("sc.csv")] }).job.inputIds).toHaveLength(2)
  })
})

describe("meeting deletion", () => {
  let dir = ""
  beforeEach(() => {
    dir = freshDataDir()
  })

  it("removes the meeting with its inputs and job history, leaving other meetings", async () => {
    const keep = createMeeting({ ...TEST_MEETING, name: "keep" })
    const gone = createMeeting(TEST_MEETING)
    const input = addInput(gone.id, "notes.txt", new TextEncoder().encode("TEST DATA"))
    const inputPath = path.join(dir, "inputs", gone.id)
    expect(existsSync(inputPath)).toBe(true)
    const { job } = createJob(gone.id, { task: "meeting_minutes", instruction: "x", inputIds: [input.id] })
    getDb().prepare("UPDATE agent_jobs SET status = 'succeeded' WHERE id = ?").run(job.id)

    const res = await deleteMeetingRoute(req(`/api/meetings/${gone.id}`, { method: "DELETE" }), ctx({ meetingId: gone.id }))
    expect(res.status).toBe(200)
    expect(() => getMeeting(gone.id)).toThrow()
    expect(listMeetings().map((m) => m.id)).toEqual([keep.id])
    expect(getDb().prepare("SELECT COUNT(*) AS c FROM agent_jobs WHERE meeting_id = ?").get(gone.id)).toMatchObject({ c: 0 })
    expect(getDb().prepare("SELECT COUNT(*) AS c FROM meeting_inputs WHERE meeting_id = ?").get(gone.id)).toMatchObject({ c: 0 })
    expect(existsSync(inputPath) ? readdirSync(inputPath) : []).toEqual([])
  })

  it("refuses while a request is queued or running, and 404s for unknown meetings", () => {
    const m = createMeeting(TEST_MEETING)
    createJob(m.id, { task: "meeting_minutes", instruction: "x" })
    expect(() => deleteMeeting(m.id)).toThrow(/진행 중인 요청/)
    expect(getMeeting(m.id).id).toBe(m.id)
    expect(() => deleteMeeting("00000000-0000-4000-8000-000000000000")).toThrow()
  })
})
