import { beforeEach, describe, expect, it } from "vitest"

import { GET as listRoute, POST as addRoute } from "../../app/api/meetings/[meetingId]/contributions/route.ts"
import { DELETE as delRoute } from "../../app/api/meetings/[meetingId]/contributions/[contributionId]/route.ts"
import { createJob } from "../../lib/meeting-workflow/agent/jobs.ts"
import PizZip from "pizzip"

import { GET as zipRoute } from "../../app/api/meetings/[meetingId]/contributions/download/route.ts"
import { createMeeting, updateMeeting } from "../../lib/meeting-workflow/service.ts"
import { ctx, freshDataDir, req, TEST_MEETING } from "./helpers.ts"

const post = (meetingId: string, fields: Record<string, string>, name = "contrib.txt", body: string = "TEST DATA contribution") => {
  const form = new FormData()
  form.append("file", new File([body], name))
  for (const [k, v] of Object.entries(fields)) form.append(k, v)
  return addRoute(req(`/api/meetings/${meetingId}/contributions`, { method: "POST", form }), ctx({ meetingId }))
}

describe("Input Contribution", () => {
  beforeEach(() => { freshDataDir() })

  it("registers other documents with title and submitter, lists them, and deletes them", async () => {
    const m = createMeeting(TEST_MEETING)
    expect((await post(m.id, {})).status).toBe(400) // title required when not tied to a work item
    expect((await post(m.id, { title: "LS", submitterEmail: "bad" })).status).toBe(400)
    expect((await post(m.id, { workItemId: "WG 7:none" })).status).toBe(404)
    const ok = await post(m.id, { title: "Liaison statement from TEST", submitterName: "Test Person", submitterEmail: "test@example.invalid" })
    expect(ok.status).toBe(201)
    const list = (await (await listRoute(req(`/api/meetings/${m.id}/contributions`), ctx({ meetingId: m.id }))).json()).contributions
    expect(list).toMatchObject([{ workItemId: null, title: "Liaison statement from TEST", submitterName: "Test Person", submitterEmail: "test@example.invalid", fileName: "contrib.txt" }])
    expect((await delRoute(req(`/api/meetings/${m.id}/contributions/${list[0].id}`, { method: "DELETE" }), ctx({ meetingId: m.id, contributionId: list[0].id }))).status).toBe(200)
    expect((await (await listRoute(req(`/api/meetings/${m.id}/contributions`), ctx({ meetingId: m.id }))).json()).contributions).toEqual([])
  })

  it("AG/AHG meetings cannot generate documents until their own template is uploaded", () => {
    const ag = createMeeting({ ...TEST_MEETING, group: "AG 6", groupType: "AG" })
    expect(() => createJob(ag.id, { task: "meeting_minutes", instruction: "x" })).toThrow(/AG 템플릿이 없습니다/)
  })

  it("numbers contributions in upload order from the start number and zips them as N###-name", async () => {
    const m = createMeeting(TEST_MEETING)
    await post(m.id, { title: "First" }, "first.txt")
    await post(m.id, { title: "Second" }, "두번째 문서.txt")
    const list = async () => (await (await listRoute(req(`/api/meetings/${m.id}/contributions`), ctx({ meetingId: m.id }))).json()).contributions
    expect((await list()).map((c: { number: string | null }) => c.number)).toEqual([null, null])
    expect((await zipRoute(req(`/api/meetings/${m.id}/contributions/download`), ctx({ meetingId: m.id }))).status).toBe(400)
    updateMeeting(m.id, { contributionStartNo: "N590" }, m.version)
    expect((await list()).map((c: { number: string | null }) => c.number)).toEqual(["N590", "N591"])
    const res = await zipRoute(req(`/api/meetings/${m.id}/contributions/download`), ctx({ meetingId: m.id }))
    expect(res.status).toBe(200)
    expect(res.headers.get("content-disposition")).toContain("N590-N591.zip")
    expect(Object.keys(new PizZip(Buffer.from(await res.arrayBuffer())).files)).toEqual(["N590-first.txt", "N591-두번째 문서.txt"])
  })

  it("accepts contribution files larger than 10MB (up to 50MB)", async () => {
    const m = createMeeting(TEST_MEETING)
    expect((await post(m.id, { title: "Big" }, "big.txt", "a".repeat(11 * 1024 * 1024))).status).toBe(201)
  })
})
