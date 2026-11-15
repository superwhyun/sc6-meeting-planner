import { readFileSync } from "node:fs"

import { beforeEach, describe, expect, it } from "vitest"

import { PUT as putDecision } from "../../app/api/meetings/[meetingId]/decisions/route.ts"
import { createMeeting, getMeeting } from "../../lib/meeting-workflow/service.ts"
import { buildHermesWorkItemsPayload, syncWorkItemsFromSheet } from "../../lib/meeting-workflow/work-items.ts"
import { ctx, freshDataDir, req, TEST_MEETING } from "./helpers.ts"

const WORK_ITEMS = [["Reference", "Document title", "Current stage"], ["ISO/IEC PWI 11111", "TEST A", "00.00"]]
const REPS = [["TEST DATA liaison list"], ["Name", "Liaison to", "Topic & Notes"], ["Test PERSON", "ITU-T SG13", "WG 7-related issues"], ["", "", ""], ["Other PERSON", "JTC 1/SC 27", "FN security"]]

describe("meeting decisions and liaison representatives", () => {
  beforeEach(() => { freshDataDir() })

  it("saves one decision field at a time and rejects unknown fields", async () => {
    const m = createMeeting(TEST_MEETING)
    const put = (body: unknown) => putDecision(req(`/api/meetings/${m.id}/decisions`, { method: "PUT", body }), ctx({ meetingId: m.id }))
    expect((await put({ key: "nextInterim", value: "Seongnam, 27-30 July 2026, hybrid" })).status).toBe(200)
    expect((await put({ key: "appreciation", value: "TTA and ETRI" })).status).toBe(200)
    expect(getMeeting(m.id).meetingDecisions).toEqual({ nextInterim: "Seongnam, 27-30 July 2026, hybrid", appreciation: "TTA and ETRI" })
    expect((await put({ key: "bogus", value: "x" })).status).toBe(400)
  })

  it("reads the Liaison Reps tab with the work items and passes the list to Hermes", () => {
    const m = createMeeting(TEST_MEETING)
    const overview = syncWorkItemsFromSheet(m.id, { fetcher: (_id, tab) => (tab === "Liaison Reps" ? REPS : WORK_ITEMS) })
    expect(overview.counts.total).toBe(1)
    expect(overview.liaison).toMatchObject({ sheetName: "Liaison Reps", error: "", reps: [
      { name: "Test PERSON", liaisonTo: "ITU-T SG13", topic: "WG 7-related issues" },
      { name: "Other PERSON", liaisonTo: "JTC 1/SC 27", topic: "FN security" },
    ] })
    expect(buildHermesWorkItemsPayload(m.id)?.liaisonRepresentatives).toHaveLength(2)
  })

  it("still loads work items when the liaison tab is missing, and keeps the error visible", () => {
    const m = createMeeting(TEST_MEETING)
    const overview = syncWorkItemsFromSheet(m.id, { liaisonSheetName: "Reps", fetcher: (_id, tab) => { if (tab === "Reps") throw new Error("Unable to parse range: Reps"); return WORK_ITEMS } })
    expect(overview.counts.total).toBe(1)
    expect(overview.liaison).toMatchObject({ sheetName: "Reps", reps: [] })
    expect(overview.liaison.error).toContain("Unable to parse range")
  })

  it("reads the Project Editors tab (seed CSV from the Seoul resolution 6.7.10) and passes it to Hermes", () => {
    const csv = readFileSync("docs/meeting-workflow/seed/project-editors-wg7.csv", "utf8")
    // minimal CSV parse (quoted fields with commas)
    const rows = csv.trim().split("\n").map((line) => Array.from(line.matchAll(/("([^"]*(?:""[^"]*)*)"|[^,]*)(,|$)/g), (m) => (m[2] ?? m[1]).replace(/""/g, '"')).slice(0, 3))
    const m = createMeeting(TEST_MEETING)
    const overview = syncWorkItemsFromSheet(m.id, { fetcher: (_id, tab) => (tab === "Project Editors" ? rows : tab === "Liaison Reps" ? REPS : WORK_ITEMS) })
    expect(overview.editors.error).toBe("")
    expect(overview.editors.editors.length).toBe(52)
    expect(overview.editors.editors[0]).toMatchObject({ designation: "16512-All", name: "Shin-Gak KANG" })
    expect(overview.editors.editors.find((e) => e.designation === "PWI-UMFIM")?.name).toBe("Junyi XIE, Chi ZHANG, Siliang SUO, Yang FANG, Pei LI")
    expect(buildHermesWorkItemsPayload(m.id)?.projectEditorRegistry).toHaveLength(52)
  })
})
