import { beforeEach, describe, expect, it } from "vitest"

import { PUT as putAgendaNote } from "../../app/api/meetings/[meetingId]/agenda-notes/route.ts"
import { syncAgendaItemsFromCsv, createMeeting, getMeeting, updateMeeting } from "../../lib/meeting-workflow/service.ts"
import { ctx, freshDataDir, req, TEST_MEETING } from "./helpers.ts"

const WG_CSV = "Committee Ref,Status,N number,Title,Short URL\nISO/IEC JTC 1/SC 6/WG 7,Available,591,TEST DATA Proposed 1st Study Report,https://sd.iso.org/documents/open/doc-591\n"

describe("Meeting Minutes notes per contribution", () => {
  beforeEach(() => {
    freshDataDir()
  })

  it("saves discussion and Output N-Doc on one agenda item and keeps them when the CSV is re-synced", async () => {
    const m = createMeeting(TEST_MEETING)
    const synced = syncAgendaItemsFromCsv(m.id, [WG_CSV]).meeting
    const item = synced.agendaItems[0]
    const res = await putAgendaNote(req(`/api/meetings/${m.id}/agenda-notes`, { method: "PUT", body: { itemId: item.id, discussion: "Agreed to circulate.", outputDocs: " N604 " } }), ctx({ meetingId: m.id }))
    expect(res.status).toBe(200)
    expect(getMeeting(m.id).agendaItems[0]).toMatchObject({ number: item.number, discussion: "Agreed to circulate.", outputDocs: "N604" })

    // another edit bumps the version; notes survive and re-sync keeps them
    const cur = getMeeting(m.id)
    updateMeeting(m.id, { zoomUrl: "https://zoom.example.invalid/x" }, cur.version)
    syncAgendaItemsFromCsv(m.id, [WG_CSV.replace("1st Study Report", "1st Study Report (rev)")])
    expect(getMeeting(m.id).agendaItems[0]).toMatchObject({ discussion: "Agreed to circulate.", outputDocs: "N604" })

    const missing = await putAgendaNote(req(`/api/meetings/${m.id}/agenda-notes`, { method: "PUT", body: { itemId: "00000000-0000-4000-8000-000000000000", discussion: "x" } }), ctx({ meetingId: m.id }))
    expect(missing.status).toBe(404)
  })
})

describe("timetable agenda items", () => {
  it("keeps projects and non-project contributions, hides contributions that belong to a project", async () => {
    const { scheduleAgendaItems } = await import("../../lib/meeting-workflow/agenda-items.ts")
    const mk = (number: string, title: string) => ({ id: crypto.randomUUID(), number, title })
    const items = [
      mk("PWI 25516", "Blockchain-enabled future network"),
      mk("TR 24988", "Satellite communication"),
      mk("N588", "Proposed Sixth draft Study Report on PWI 25516"),
      mk("N590", "Proposed initial draft for ISO/IEC AWI TR 24988"),
      mk("N597", "Comments on WG 7 N 590"),
      mk("N598", "Proposing a draft liaison statement to JTC 3"),
      mk("N595", "New Work Item Proposal - EV charger networks"),
    ]
    expect(scheduleAgendaItems(items).map((a) => a.number)).toEqual(["PWI 25516", "TR 24988", "N598", "N595"])
    // no projects yet → nothing is hidden
    expect(scheduleAgendaItems(items.filter((a) => a.number.startsWith("N")))).toHaveLength(5)
  })
})
