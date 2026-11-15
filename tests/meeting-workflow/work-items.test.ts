import { beforeEach, describe, expect, it } from "vitest"

import { GET as getWorkItems, POST as postWorkItems, PUT as putWorkItems } from "../../app/api/meetings/[meetingId]/work-items/route.ts"
import { buildInput } from "../../lib/meeting-workflow/agent/prompt.ts"
import { createMeeting, getMeeting, updateMeeting } from "../../lib/meeting-workflow/service.ts"
import {
  buildHermesWorkItemsPayload,
  extractSpreadsheetId,
  parseSheetValuesToWorkItems,
  getMeetingWorkItemsOverview,
  syncWorkItemsFromSheet,
} from "../../lib/meeting-workflow/work-items.ts"
import { ctx, freshDataDir, req, TEST_MEETING } from "./helpers.ts"

const SAMPLE_SHEET_ROWS: string[][] = [
  [
    "Alert",
    "Detailed alert",
    "Target date",
    "Limit date",
    "Cancellation date",
    "Timeframe",
    "Action",
    "Reference",
    "Document title",
    "Developing committee",
    "Current stage",
    "Stage date",
    "Project ID",
    "Acronym",
    "3 Year Deadline",
    "2 Year Deadline",
    "Due Date",
    "Next Plan",
    "Project Editor",
    "Project Link",
    "OSD",
    "Latest Doc",
    "Project Leaders",
  ],
  [
    "-",
    "-",
    "-",
    "2028-10-27",
    "2028-10-28",
    "SDT 36",
    "",
    "ISO/IEC WD 25505-2.2",
    "Telecommunications and information exchange between systems — Charging communication interface protocols for autonomous moving machines — Part 2: Communication protocol",
    "ISO/IEC JTC 1/SC 6/WG 7",
    "20.60",
    "2026-10-25",
    "94418",
    "CCIP-AMM-2",
    "2029-04-27",
    "2029-04-27",
    "2029-04-27",
    "",
    "Zhenhai HUANG",
    "https://sd.iso.org/projects/project/94418/overview",
    "https://sd.iso.org/projects/project/94418/online-docs",
    "-",
    "Zhenhai HUANG (zhenhai.huang@iwncomm.com)",
  ],
  [
    "-",
    "-",
    "-",
    "2029-04-28",
    "2029-04-29",
    "SDT 36",
    "",
    "ISO/IEC AWI TR 24988",
    "Telecommunications and information exchange between systems — Application of satellite communication in mountainous power system environments",
    "ISO/IEC JTC 1/SC 6/WG 7",
    "20.00",
    "2026-04-28",
    "94431",
    "TR-ASCME",
    "2029-04-28",
    "2028-04-28",
    "2029-04-28",
    "",
    "Mengyang Lan",
    "https://sd.iso.org/projects/project/94431/overview",
    "https://sd.iso.org/projects/project/94431/online-docs",
    "N611",
    "Mengyang Lan (lanmengyang0405@163.com)",
    "Jianying Liu (liujy1@cesi.cn)",
  ],
  [
    "-",
    "-",
    "-",
    "-",
    "-",
    "SDT 36",
    "",
    "ISO/IEC PWI 25516",
    "Telecommunications and information exchange between systems — Blockchain-enabled future network",
    "ISO/IEC JTC 1/SC 6/WG 7",
    "00.00",
    "2024-10-16",
    "90598",
    "PWI-BEFN",
    "2027-10-16",
    "2026-10-16",
    "2027-04-01",
    "TR (1), NP (1)",
    "Xiaodan Tang",
    "https://sd.iso.org/projects/project/90598/overview",
    "-",
    "N609",
    "Zhaohua Long (longzh@cqupt.edu.cn)",
    "Xiaodan Tang (tangxiaodan@csu.ac.cn)",
  ],
  [
    "-",
    "-",
    "-",
    "-",
    "-",
    "SDT 36",
    "",
    "ISO/IEC PWI 26039",
    "Telecommunications and information exchange between systems — Fine-grained offloading decision method for satellite mobile edge computing",
    "ISO/IEC JTC 1/SC 6/WG 7",
    "00.00",
    "2025-06-27",
    "92385",
    "PWI- FMPAA",
    "2028-06-27",
    "2027-06-27",
    "2027-06-27",
    "",
    "Chang SU",
    "https://sd.iso.org/projects/project/92385/overview",
    "-",
    "N507",
    "Hyun Kook Kahng (kahng@korea.ac.kr)",
  ],
]

describe("Google Sheet Work Items master & per-meeting management", () => {
  beforeEach(() => {
    freshDataDir()
  })

  it("extracts spreadsheetId from full URL or raw ID", () => {
    expect(
      extractSpreadsheetId("https://docs.google.com/spreadsheets/d/1rjzdQPxncGIOAQIJQjcQyzDYMgxnO51X4UfCgHVdTxs/edit?usp=sharing"),
    ).toBe("1rjzdQPxncGIOAQIJQjcQyzDYMgxnO51X4UfCgHVdTxs")
    expect(extractSpreadsheetId("1rjzdQPxncGIOAQIJQjcQyzDYMgxnO51X4UfCgHVdTxs")).toBe(
      "1rjzdQPxncGIOAQIJQjcQyzDYMgxnO51X4UfCgHVdTxs",
    )
    expect(() => extractSpreadsheetId("bad")).toThrow(/Google Spreadsheet/)
  })

  it("parses Google Sheet rows including trailing Project Leaders cells and normalizes titles/acronyms", () => {
    const parsed = parseSheetValuesToWorkItems(SAMPLE_SHEET_ROWS, "WG 7", "2026-11-14T12:00:00Z")
    expect(parsed).toHaveLength(4)
    expect(parsed[0]).toMatchObject({
      reference: "ISO/IEC WD 25505-2.2",
      shortId: "25505-2",
      deliverable: "IS (Part 2)",
      projectLeader: "Zhenhai HUANG",
      stage: "20.60",
    })
    expect(parsed[1].leaders).toEqual([
      "Mengyang Lan (lanmengyang0405@163.com)",
      "Jianying Liu (liujy1@cesi.cn)",
    ])
    expect(parsed[2]).toMatchObject({
      shortId: "PWI 25516",
      shortTitle: "Blockchain-enabled future network",
      deliverable: "Study Report",
      twoYearDeadline: "2026-10-16",
      projectLeader: "Zhaohua Long",
    })
    expect(parsed[3].acronym).toBe("PWI-FMPAA")
  })

  it("counts PWIs due before the next plenary date, or within one year when it is not set", () => {
    const meeting = createMeeting(TEST_MEETING) // starts 2026-11-30
    syncWorkItemsFromSheet(meeting.id, { fetcher: () => SAMPLE_SHEET_ROWS })
    const oneYear = getMeetingWorkItemsOverview(meeting.id)
    expect(oneYear).toMatchObject({ nextPlenaryDate: "", nearDeadlineLimit: "2027-11-30" })
    expect(oneYear.counts.near2y).toBe(1) // PWI 26039, 2-year deadline 2027-06-27
    updateMeeting(meeting.id, { nextPlenaryDate: "2027-03-01" }, getMeeting(meeting.id).version)
    const plenary = getMeetingWorkItemsOverview(meeting.id)
    expect(plenary).toMatchObject({ nextPlenaryDate: "2027-03-01", nearDeadlineLimit: "2027-03-01" })
    expect(plenary.counts.near2y).toBe(0)
    expect(plenary.counts.over2y).toBe(1)
  })

  it("reads Latest N-Doc from either the 'Latest N-Doc' or legacy 'Latest Doc' header", () => {
    const legacy = parseSheetValuesToWorkItems(SAMPLE_SHEET_ROWS, "WG 7")
    expect(legacy[2].latestDoc).toBe("N609")

    const renamed = SAMPLE_SHEET_ROWS.map((row, idx) =>
      idx === 0 ? row.map((h) => (h === "Latest Doc" ? "Latest N-Doc" : h)) : row,
    )
    const parsed = parseSheetValuesToWorkItems(renamed, "WG 7")
    expect(parsed[1].latestDoc).toBe("N611")
    expect(parsed[2].latestDoc).toBe("N609")
    expect(parsed[0].latestDoc).toBe("-")
  })

  it("syncs work items, computes 2-year PWI status, updates meeting overlay, and syncs agendaItems", async () => {
    const meeting = createMeeting(TEST_MEETING)

    const overview = syncWorkItemsFromSheet(meeting.id, {
      fetcher: () => SAMPLE_SHEET_ROWS,
    })

    expect(overview.counts).toEqual({
      total: 4,
      joint: 1,
      active: 1,
      pwi: 2,
      excluded: 0,
      over2y: 1,
      near2y: 1,
    })

    const pwiOver = overview.items.find((i) => i.shortId === "PWI 25516")!
    expect(pwiOver.pwi2YearStatus).toBe("over_2y")

    const pwiNear = overview.items.find((i) => i.shortId === "PWI 26039")!
    expect(pwiNear.pwi2YearStatus).toBe("near_2y")

    const putRes = await putWorkItems(
      req(`/api/meetings/${meeting.id}/work-items`, {
        method: "PUT",
        body: {
          workItemId: pwiOver.id,
          status: "progressed",
          decisionNote: "Agreed to initiate NP ballot with Zhaohua Long as Project Leader",
        },
      }),
      ctx({ meetingId: meeting.id }),
    )
    expect(putRes.status).toBe(200)
    const putBody = (await putRes.json()) as { overview: typeof overview }
    const updatedItem = putBody.overview.items.find((i) => i.id === pwiOver.id)!
    expect(updatedItem.meetingStatus).toBe("progressed")
    expect(updatedItem.decisionNote).toContain("NP ballot")

    const agendaRes = await postWorkItems(
      req(`/api/meetings/${meeting.id}/work-items`, {
        method: "POST",
        body: { action: "sync_agenda" },
      }),
      ctx({ meetingId: meeting.id }),
    )
    expect(agendaRes.status).toBe(200)
    const savedMeeting = getMeeting(meeting.id)
    expect(savedMeeting.agendaItems.some((a) => a.number === "25505-2")).toBe(true)
    expect(savedMeeting.agendaItems.some((a) => a.number === "TR 24988")).toBe(true)
    expect(savedMeeting.agendaItems.some((a) => a.number === "PWI 25516")).toBe(true)

    const getRes = await getWorkItems(
      req(`/api/meetings/${meeting.id}/work-items`),
      ctx({ meetingId: meeting.id }),
    )
    expect(getRes.status).toBe(200)

    const payload = buildHermesWorkItemsPayload(meeting.id)
    expect(payload).not.toBeNull()
    const promptInput = buildInput({
      jobId: "job-1",
      task: "draft_agenda",
      instruction: "Draft agenda",
      meeting: { name: meeting.name },
      workItems: payload,
      inputs: [],
      previous: [],
      template: { name: "template.docx", path: "/tmp/template.docx" },
      outputDir: "/tmp/out",
    })
    expect(promptInput).toContain("work items master (synced from Google Sheet + meeting notes, JSON):")
    expect(promptInput).toContain("Agreed to initiate NP ballot")
  })
})
