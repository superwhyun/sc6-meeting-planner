import { beforeEach, describe, expect, it } from "vitest"

import { GET as listRoute, POST as addRoute } from "../../app/api/meetings/[meetingId]/contributions/route.ts"
import { DELETE as delRoute, PUT as putRoute } from "../../app/api/meetings/[meetingId]/contributions/[contributionId]/route.ts"
import { createJob } from "../../lib/meeting-workflow/agent/jobs.ts"
import PizZip from "pizzip"

import { GET as zipRoute } from "../../app/api/meetings/[meetingId]/contributions/download/route.ts"
import { POST as lockRoute } from "../../app/api/meetings/[meetingId]/contributions/lock/route.ts"
import { PUT as workItemRoute } from "../../app/api/meetings/[meetingId]/work-items/route.ts"
import { buildHermesWorkItemsPayload, syncWorkItemsFromSheet } from "../../lib/meeting-workflow/work-items.ts"
import { createMeeting, updateMeeting } from "../../lib/meeting-workflow/service.ts"
import { ctx, freshDataDir, req, TEST_MEETING } from "./helpers.ts"

const post = (meetingId: string, fields: Record<string, string>, name = "contrib.txt", body: string | Uint8Array<ArrayBuffer> = "TEST DATA contribution") => {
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

  it("accepts pptx for input contributions only, and checks its structure", async () => {
    const m = createMeeting(TEST_MEETING)
    const pptx = new PizZip()
    pptx.file("[Content_Types].xml", "<Types/>")
    pptx.file("ppt/presentation.xml", "<p:presentation/>")
    const pptxBytes = new Uint8Array(pptx.generate({ type: "uint8array" }))
    expect((await post(m.id, { title: "Slides" }, "slides.pptx", pptxBytes)).status).toBe(201)
    const notPptx = new PizZip()
    notPptx.file("word/document.xml", "<w:document/>")
    expect((await post(m.id, { title: "Fake" }, "fake.pptx", new Uint8Array(notPptx.generate({ type: "uint8array" })))).status).toBe(400)
    expect((await post(m.id, { title: "Text" }, "text.pptx", "TEST DATA")).status).toBe(400)
    expect((await post(m.id, { kind: "output", title: "Output text" }, "out.txt")).status).toBe(201)
    expect((await post(m.id, { kind: "output", title: "Output slides" }, "slides.pptx", pptxBytes)).status).toBe(400)
  })

  it("lets a contribution keep a number it already received, and auto numbering skips it", async () => {
    const m = createMeeting(TEST_MEETING)
    updateMeeting(m.id, { contributionStartNo: "N590" }, m.version)
    for (const t of ["A", "B", "C", "D"]) expect((await post(m.id, { title: t }, `${t}.txt`)).status).toBe(201)
    const list = async () => (await (await listRoute(req(`/api/meetings/${m.id}/contributions`), ctx({ meetingId: m.id }))).json()).contributions as Array<{ id: string; title: string; number: string; manualNumber: boolean }>
    const put = (id: string, body: Record<string, unknown>) => putRoute(req(`/api/meetings/${m.id}/contributions/${id}`, { method: "PUT", body }), ctx({ meetingId: m.id, contributionId: id }))
    const byTitle = async () => Object.fromEntries((await list()).map((c) => [c.title, c.number]))
    expect(await byTitle()).toEqual({ A: "N590", B: "N591", C: "N592", D: "N593" })
    const d = (await list()).find((c) => c.title === "D")!
    expect((await put(d.id, { manualNumber: "n591" })).status).toBe(200)
    expect(await byTitle()).toEqual({ A: "N590", B: "N592", C: "N593", D: "N591" })
    expect((await list()).find((c) => c.title === "D")!.manualNumber).toBe(true)
    const a = (await list()).find((c) => c.title === "A")!
    expect((await put(a.id, { manualNumber: "N591" })).status).toBe(400) // already manually assigned to D
    expect((await put(a.id, { manualNumber: "abc" })).status).toBe(400)
    // decision note updates must not touch the manual number
    expect((await put(d.id, { decisionNote: "noted" })).status).toBe(200)
    expect((await byTitle()).D).toBe("N591")
    // lock keeps the manual number; late submissions continue after the largest number
    expect((await lockRoute(req(`/api/meetings/${m.id}/contributions/lock`, { method: "POST", body: { locked: true } }), ctx({ meetingId: m.id }))).status).toBe(200)
    expect((await post(m.id, { title: "E" }, "E.txt")).status).toBe(201)
    expect(await byTitle()).toEqual({ A: "N590", B: "N592", C: "N593", D: "N591", E: "N594" })
    expect((await put(a.id, { manualNumber: "N594" })).status).toBe(400) // used by E while locked
    expect((await put(a.id, { manualNumber: "N600" })).status).toBe(200)
    expect((await post(m.id, { title: "F" }, "F.txt")).status).toBe(201)
    expect((await byTitle()).F).toBe("N601")
    // clearing returns D to automatic numbering once unlocked
    expect((await lockRoute(req(`/api/meetings/${m.id}/contributions/lock`, { method: "POST", body: { locked: false } }), ctx({ meetingId: m.id }))).status).toBe(200)
    expect((await put(d.id, { manualNumber: "" })).status).toBe(200)
    expect((await list()).find((c) => c.title === "D")!.manualNumber).toBe(false)
  })

  it("accepts contribution files larger than 10MB (up to 50MB)", async () => {
    const m = createMeeting(TEST_MEETING)
    expect((await post(m.id, { title: "Big" }, "big.txt", "a".repeat(11 * 1024 * 1024))).status).toBe(201)
  })

  it("numbers in screen order (work items first, then other documents) and can lock numbers for late submissions", async () => {
    const m = createMeeting(TEST_MEETING)
    syncWorkItemsFromSheet(m.id, { fetcher: () => [["Reference", "Document title", "Current stage"], ["ISO/IEC PWI 11111", "TEST A", "00.00"], ["ISO/IEC PWI 22222", "TEST B", "00.00"]] })
    const list = async () => (await (await listRoute(req(`/api/meetings/${m.id}/contributions`), ctx({ meetingId: m.id }))).json()).contributions as Array<{ id: string; fileName: string; number: string | null }>
    const names = async () => (await list()).map((c) => `${c.number}:${c.fileName}`)
    await post(m.id, { title: "LS" }, "other.txt")
    await post(m.id, { workItemId: "WG 7:ISO/IEC PWI 22222" }, "b.txt")
    await post(m.id, { workItemId: "WG 7:ISO/IEC PWI 11111" }, "a.txt")
    updateMeeting(m.id, { contributionStartNo: "N590" }, m.version)
    expect(await names()).toEqual(["N590:a.txt", "N591:b.txt", "N592:other.txt"])

    const lock = (locked: boolean) => lockRoute(req(`/api/meetings/${m.id}/contributions/lock`, { method: "POST", body: { locked } }), ctx({ meetingId: m.id }))
    expect((await lock(true)).status).toBe(200)
    // late submission to the first work item gets the next number; earlier numbers stay
    await post(m.id, { workItemId: "WG 7:ISO/IEC PWI 11111" }, "late.txt")
    expect(await names()).toEqual(["N590:a.txt", "N593:late.txt", "N591:b.txt", "N592:other.txt"])
    // deleting keeps the gap
    const b = (await list()).find((c) => c.fileName === "b.txt")!
    await delRoute(req(`/api/meetings/${m.id}/contributions/${b.id}`, { method: "DELETE" }), ctx({ meetingId: m.id, contributionId: b.id }))
    expect(await names()).toEqual(["N590:a.txt", "N593:late.txt", "N592:other.txt"])
    const zip = await zipRoute(req(`/api/meetings/${m.id}/contributions/download`), ctx({ meetingId: m.id }))
    expect(Object.keys(new PizZip(Buffer.from(await zip.arrayBuffer())).files)).toEqual(["N590-a.txt", "N592-other.txt", "N593-late.txt"])
    // unlocking renumbers in screen order
    expect((await lock(false)).status).toBe(200)
    expect(await names()).toEqual(["N590:a.txt", "N591:late.txt", "N592:other.txt"])
  })

  it("pre-assigns output numbers to work items with input contributions and prefixes output filenames in ZIP", async () => {
    const m = createMeeting(TEST_MEETING)
    syncWorkItemsFromSheet(m.id, {
      fetcher: () => [
        ["Reference", "Document title", "Current stage"],
        ["ISO/IEC PWI 11111", "TEST A", "00.00"],
        ["ISO/IEC PWI 22222", "TEST B (no input)", "00.00"],
        ["ISO/IEC PWI 33333", "TEST C", "00.00"],
      ],
    })
    await post(m.id, { workItemId: "WG 7:ISO/IEC PWI 11111" }, "in-a.txt")
    await post(m.id, { workItemId: "WG 7:ISO/IEC PWI 33333" }, "in-c.txt")
    await post(m.id, { title: "Incoming LS from SC 42" }, "in-ls.txt")

    const m2 = updateMeeting(m.id, { contributionStartNo: "N590", outputStartNo: "N604" }, m.version)
    expect(m2.outputStartNo).toBe("N604")

    // Before uploading any output document, only work items with input contributions get pre-assigned output numbers
    const beforeUpload = await (await listRoute(req(`/api/meetings/${m.id}/contributions?kind=output`), ctx({ meetingId: m.id }))).json()
    expect(beforeUpload.outputNumbersByWorkItem).toEqual({
      "WG 7:ISO/IEC PWI 11111": ["N604"],
      "WG 7:ISO/IEC PWI 33333": ["N605"],
    })

    // Uploading output to the 3rd work item FIRST still receives its pre-assigned number N605 (N604 stays reserved for PWI 11111)
    await post(m.id, { kind: "output", workItemId: "WG 7:ISO/IEC PWI 33333" }, "out-c.txt")
    const zipPartial = await zipRoute(req(`/api/meetings/${m.id}/contributions/download?kind=output`), ctx({ meetingId: m.id }))
    expect(zipPartial.status).toBe(200)
    expect(Object.keys(new PizZip(Buffer.from(await zipPartial.arrayBuffer())).files)).toEqual(["N605-out-c.txt"])

    // Now upload output for PWI 11111 and an "other" output document
    await post(m.id, { kind: "output", workItemId: "WG 7:ISO/IEC PWI 11111" }, "out-a.txt")
    await post(m.id, { kind: "output", title: "Draft LS" }, "out-ls.txt")

    const res = await (await listRoute(req(`/api/meetings/${m.id}/contributions?kind=output`), ctx({ meetingId: m.id }))).json()
    expect(res.inputs.map((c: { number: string; fileName: string }) => `${c.number}:${c.fileName}`)).toEqual([
      "N590:in-a.txt",
      "N591:in-c.txt",
      "N592:in-ls.txt",
    ])
    const lsInput = res.inputs.find((c: { fileName: string }) => c.fileName === "in-ls.txt")!
    const noteRes = await putRoute(req(`/api/meetings/${m.id}/contributions/${lsInput.id}`, { method: "PUT", body: { decisionNote: "Noted. Draft reply in N606." } }), ctx({ meetingId: m.id, contributionId: lsInput.id }))
    expect(noteRes.status).toBe(200)
    expect((await noteRes.json()).contribution.decisionNote).toBe("Noted. Draft reply in N606.")
    expect(res.outputs.map((c: { number: string; fileName: string }) => `${c.number}:${c.fileName}`)).toEqual([
      "N604:out-a.txt",
      "N605:out-c.txt",
      "N606:out-ls.txt",
    ])

    const zip = await zipRoute(req(`/api/meetings/${m.id}/contributions/download?kind=output`), ctx({ meetingId: m.id }))
    expect(zip.status).toBe(200)
    expect(zip.headers.get("content-disposition")).toContain("OutputDocs-N604-N606.zip")
    expect(Object.keys(new PizZip(Buffer.from(await zip.arrayBuffer())).files)).toEqual([
      "N604-out-a.txt",
      "N605-out-c.txt",
      "N606-out-ls.txt",
    ])

    const payload = buildHermesWorkItemsPayload(m.id) as {
      items: Array<{ shortId: string; assignedOutputNumbers: string[]; inputContributions: Array<{ number: string }>; outputDocuments: Array<{ number: string }> }>
      otherInputContributions: Array<{ number: string; decisionNote: string }>
      otherOutputDocuments: Array<{ number: string }>
    }
    const item1 = payload.items.find((i) => i.shortId === "PWI 11111")!
    const item2 = payload.items.find((i) => i.shortId === "PWI 22222")!
    expect(item1.assignedOutputNumbers).toEqual(["N604"])
    expect(item2.assignedOutputNumbers).toEqual([])
    expect(item1.inputContributions.map((c) => c.number)).toEqual(["N590"])
    expect(item1.outputDocuments.map((c) => c.number)).toEqual(["N604"])
    expect(payload.otherInputContributions).toMatchObject([{ number: "N592", decisionNote: "Noted. Draft reply in N606." }])
    expect(payload.otherOutputDocuments.map((c) => c.number)).toEqual(["N606"])
  })

  it("skips output numbering for OSD-only work items and keeps their input numbering", async () => {
    const m = createMeeting({ ...TEST_MEETING, contributionStartNo: "N590", outputStartNo: "N604" })
    const [osd, regular] = syncWorkItemsFromSheet(m.id, { fetcher: () => [
      ["Reference", "Document title", "Current stage"],
      ["ISO/IEC PWI 11111", "TEST OSD", "00.00"],
      ["ISO/IEC PWI 22222", "TEST numbered", "00.00"],
    ] }).items
    await post(m.id, { workItemId: osd.id }, "osd-input.txt")
    await post(m.id, { workItemId: regular.id }, "regular-input.txt")
    const setExcluded = (outputNumberExcluded: boolean) => workItemRoute(req(`/api/meetings/${m.id}/work-items`, {
      method: "PUT", body: { workItemId: osd.id, outputNumberExcluded },
    }), ctx({ meetingId: m.id }))
    const list = async () => (await listRoute(req(`/api/meetings/${m.id}/contributions?kind=output`), ctx({ meetingId: m.id }))).json()
    expect((await list()).outputNumbersByWorkItem).toEqual({ [osd.id]: ["N604"], [regular.id]: ["N605"] })
    expect((await setExcluded(true)).status).toBe(200)
    expect((await list()).outputNumbersByWorkItem).toEqual({ [regular.id]: ["N604"] })
    expect((await list()).inputs.map((c: { number: string }) => c.number)).toEqual(["N590", "N591"])
    expect(buildHermesWorkItemsPayload(m.id)).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ shortId: osd.shortId, outputNumberExcluded: true, assignedOutputNumbers: [] })]),
    })

    const lock = (locked: boolean) => lockRoute(req(`/api/meetings/${m.id}/contributions/lock?kind=output`, {
      method: "POST", body: { locked, kind: "output" },
    }), ctx({ meetingId: m.id }))
    await post(m.id, { kind: "output", workItemId: regular.id }, "regular-out.txt")
    expect((await lock(true)).status).toBe(200)
    expect((await setExcluded(false)).status).toBe(409)
    await post(m.id, { kind: "output", workItemId: osd.id }, "osd-notes.txt")
    await post(m.id, { kind: "output", title: "Other output" }, "other-out.txt")
    expect((await list()).outputs).toMatchObject([
      { fileName: "osd-notes.txt", number: null, outputNumberExcluded: true },
      { fileName: "regular-out.txt", number: "N604" },
      { fileName: "other-out.txt", number: "N605" },
    ])
    const zip = await zipRoute(req(`/api/meetings/${m.id}/contributions/download?kind=output`), ctx({ meetingId: m.id }))
    expect(Object.keys(new PizZip(Buffer.from(await zip.arrayBuffer())).files)).toEqual(["N604-regular-out.txt", "N605-other-out.txt", "osd-notes.txt"])
    expect((await lock(false)).status).toBe(200)
    expect((await setExcluded(false)).status).toBe(200)
    expect((await list()).outputNumbersByWorkItem).toEqual({ [osd.id]: ["N604"], [regular.id]: ["N605"] })
  })
})
