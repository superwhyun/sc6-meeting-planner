import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import PizZip from "pizzip"
import { describe, expect, it } from "vitest"

import { STAGE_TEMPLATES } from "../../lib/meeting-workflow/agent/prompt.ts"
import { extractTemplate, finalizeDocx, renderTemplate } from "../../lib/meeting-workflow/filldoc-cli.ts"
import { docxText } from "../../lib/meeting-workflow/render.ts"
import { loadRegistry } from "../../lib/meeting-workflow/template-registry.ts"

const entry = (id: string) => loadRegistry(process.cwd()).templates.find((t) => t.id === id)!
type Placeholder = { key: string; isLoop?: boolean; fields?: string[] }

async function render(id: string, patch: (data: Record<string, unknown>, ph: Placeholder[]) => void) {
  const t = entry(id)
  const ph = (await extractTemplate(process.cwd(), t.file)) as Placeholder[]
  const data: Record<string, unknown> = Object.fromEntries(ph.map((p) => [p.key, p.isLoop ? [] : "TEST DATA"]))
  patch(data, ph)
  const out = path.join(mkdtempSync(path.join(tmpdir(), "mw-render-")), "out.docx")
  await renderTemplate(process.cwd(), t.file, data, out)
  return finalizeDocx(new Uint8Array(readFileSync(out)), { linkifyStyle: t.linkifyStyle, mergeColumnHeader: t.mergeColumnHeader })
}

const rowsOf = (bytes: Uint8Array) => Array.from(new PizZip(bytes).file("word/document.xml")!.asText().matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g), (r) => Array.from(r[0].matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g), (t) => t[1]).join(" "))

describe("Meeting Minutes rendered with the filldoc CLI", { timeout: 30_000 }, () => {
  it("keeps the writing instructions for every field in the template, not in the app prompt", async () => {
    const ph = (await extractTemplate(process.cwd(), entry(STAGE_TEMPLATES.meeting_minutes.id).file)) as Array<Placeholder & { description?: string; fieldDescriptions?: Record<string, string> }>
    for (const p of ph) {
      if (p.isLoop) expect(Object.keys(p.fieldDescriptions ?? {}).sort(), p.key).toEqual([...p.fields!].sort())
      else expect(p.description, p.key).toBeTruthy()
    }
  })

  it("renders the N616 discussion and timetable as native Word tables", async () => {
    const id = STAGE_TEMPLATES.meeting_minutes.id
    const proposal = "Contribution N601 proposed adding an interoperability test. Following discussion of the scope and test conditions, the group developed output document N650."
    const osd = "Contribution N603 proposed revisions to the study report. The group discussed the proposed wording and agreed to continue the work in OSD."
    const bytes = await render(id, (data) => {
      data["discussion-rows"] = [
        { "discussion-reference": "N601, N602", "discussion-work-item": "PWI 11111 (REPORT)", "discussion-narrative": proposal },
        { "discussion-reference": "N603", "discussion-work-item": "PWI 22222", "discussion-narrative": osd },
      ]
      data["timetable-annex"] = [{
        "annex-title": "Annex A. Timetable (final)",
        "minutes-timetable": [{
          "timetable-date": "2027-06-07 (Mon)", "timetable-period": "AM", "timetable-session": "Session 1",
          "timetable-time": "09:00–10:30", "timetable-purpose": "Opening and project discussion", "timetable-documents": "N601",
        }],
      }]
    })
    const header = "No. Work Item Discussion / Decisions"
    expect(rowsOf(bytes)).toEqual([
      header, `N601, N602 PWI 11111 (REPORT) ${proposal}`, `N603 PWI 22222 ${osd}`,
      "Date &amp; Time Purpose Documents", "2027-06-07 (Mon) AM Session 1 09:00–10:30 Opening and project discussion N601",
    ])
    const body = docxText(bytes).join("\n")
    expect(body).toMatch(/Welcome and Introductions[\s\S]*Discussion[\s\S]*PWI 11111[\s\S]*Future meetings[\s\S]*Review of Actions and Meeting Close[\s\S]*Annex A\. Timetable \(final\)/)
    expect(body).not.toMatch(/Seongnam|N583|N614/)
    expect(body).not.toContain("{{")
    const xml = new PizZip(bytes).file("word/document.xml")!.asText()
    expect(xml.match(/<w:tbl[ >]/g)).toHaveLength(2)
    expect(rowsOf(await render(id, () => {}))).toEqual([header])
  })
})

describe("agenda templates rendered with the filldoc CLI", { timeout: 30_000 }, () => {
  it("Final: contributions after each base document, Annex A/B with Date merged", async () => {
    const groups = ["joint_items", "active_items", "pwi_items"]
    const bytes = await render(STAGE_TEMPLATES.final_agenda.id, (data, ph) => {
      for (const g of groups) {
        const fields = ph.find((p) => p.key === g)!.fields!
        expect(fields).toContain("contributions")
        data[g] = [1, 2].map((n) => ({ ...Object.fromEntries(fields.map((k) => [k, "TEST DATA"])), latest_doc: `BASE-${g}-${n}`, contributions: `WG 7 N9001 — First ${g}-${n}\nWG 7 N9002 — Second ${g}-${n}` }))
      }
      Object.assign(data, {
        draft_stage: "Final", time_plan_title: "Time Plan", remote_participation: "Zoom: https://zoom.example.invalid/annex-check",
        time_plan: [
          { date: "2027-06-07 (Mon)", session: "09:00–10:30", group: "WG 7", items: "8.1.1 Project discussion", notes: "Opening" },
          { date: "2027-06-07 (Mon)", session: "10:45–12:00", group: "WG 1 & WG 7 Joint meeting", items: "Review of TEST\nReview contributions", notes: "" },
          { date: "2027-06-08 (Tue)", session: "09:00–10:30", group: "WG 7", items: "Review output", notes: "Review Outputs" },
        ],
      })
    })
    const rows = rowsOf(bytes)
    for (const g of groups) for (const n of [1, 2]) {
      const i = rows.findIndex((r) => r.includes(`BASE-${g}-${n}`))
      expect(rows[i + 1]).toContain("Contributions")
      expect(rows[i + 1]).toContain(`WG 7 N9002 — Second ${g}-${n}`)
    }
    const text = docxText(bytes).join("\n")
    expect(text.indexOf("zoom.example.invalid/annex-check")).toBeGreaterThan(text.indexOf("Annex A."))
    const plan = rows.slice(rows.findIndex((r) => r.startsWith("Date Session Group Items Notes")))
    expect(plan.slice(0, 4)).toEqual(["Date Session Group Items Notes", "2027-06-07 (Mon) 09:00–10:30 WG 7 8.1.1 Project discussion Opening", "10:45–12:00 WG 1 &amp; WG 7 Joint meeting Review of TEST Review contributions", "2027-06-08 (Tue) 09:00–10:30 WG 7 Review output Review Outputs"])
    const xml = new PizZip(bytes).file("word/document.xml")!.asText()
    expect(xml.slice(xml.lastIndexOf("<w:tbl>")).match(/<w:vMerge w:val="restart"\/>/g)).toHaveLength(1)
  })

  it("Final: sections 4 and 5 list documents as \"[doc_no] title\" bullets", async () => {
    const bytes = await render(STAGE_TEMPLATES.final_agenda.id, (data, ph) => {
      expect(ph.find((p) => p.key === "general_issues")?.fields).toEqual(["doc_no", "title"])
      data.general_issues = [
        { doc_no: "SC 6/N1234", title: "Summary of voting on ISO/IEC 25505-2" },
        { doc_no: "WG 7/N612", title: "Convenor report" },
      ]
      data.previous_results = [{ doc_no: "WG 7/N602", title: "Meeting report of Seongnam" }]
    })
    const xml = new PizZip(bytes).file("word/document.xml")!.asText()
    const paras = Array.from(xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g), (m) => ({ bullet: m[0].includes("<w:numPr>"), text: Array.from(m[0].matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g), (t) => t[1]).join("") }))
    const start = paras.findIndex((p) => p.text === "4. General issues")
    const end = paras.findIndex((p) => p.text.startsWith("5. Review"))
    const items = paras.slice(start + 1, end).filter((p) => p.bullet).map((p) => p.text)
    expect(items).toEqual(["[SC 6/N1234] Summary of voting on ISO/IEC 25505-2", "[WG 7/N612] Convenor report"])
    const s5 = paras.findIndex((p) => p.text.startsWith("5. Review"))
    const s6 = paras.findIndex((p) => p.text.startsWith("6. Liaison"))
    expect(paras.slice(s5 + 1, s6).filter((p) => p.bullet).map((p) => p.text)).toEqual(["[WG 7/N602] Meeting report of Seongnam"])
    expect(xml).not.toContain("general_issues")
    expect(xml).not.toContain("[TBD]")
  })

  it("Resolutions: tables follow the SC 6 patterns with data-driven column headers", async () => {
    const bytes = await render(STAGE_TEMPLATES.draft_resolutions.id, (data) => {
      Object.assign(data, { group_heading: "WG 7 Resolutions", details: [], table2: [], table3: [], table4: [], rows: [] })
      data.resolutions = [
        { no: "6.7.1", title: "Extension of the lifetime of the ongoing PWIs", operative_text: "SC 6 gives authorization for the extension ...", support: "WG7.5", details: [], table2: [], table4: [],
          table3: [{ caption: "", h1: "Designation", h2: "Title", h3: "Project editors", rows: [{ c1: "PWI 25516 (BEFN)", c2: "Blockchain-enabled Future Network", c3: "Xiaodan TANG" }] }] },
        { no: "6.A.1", title: "Appreciation", operative_text: "SC 6 expresses its sincere appreciation ...", support: "", details: [], table2: [], table3: [], table4: [] },
      ]
    })
    const rows = rowsOf(bytes)
    expect(rows).toEqual(["Designation Title Project editors", "PWI 25516 (BEFN) Blockchain-enabled Future Network Xiaodan TANG"])
    const text = docxText(bytes)
    expect(text).toContain("WG 7 Resolutions")
    expect(text).toContain("Resolution 6.7.1\tExtension of the lifetime of the ongoing PWIs")
    expect(text).toContain("Resolution 6.A.1\tAppreciation")
    expect(new PizZip(bytes).file("word/document.xml")!.asText()).not.toMatch(/\{\{|table[234]|\bh[1-4]\b/)
  })

  it("Draft: no contribution rows, Annex A/B with TBD", async () => {
    const ph = (await extractTemplate(process.cwd(), entry(STAGE_TEMPLATES.draft_agenda.id).file)) as Placeholder[]
    expect(ph.find((p) => p.key === "active_items")!.fields).not.toContain("contributions")
    expect(ph.find((p) => p.key === "time_plan")!.fields).toEqual(["date", "session", "group", "items"])
    const bytes = await render(STAGE_TEMPLATES.draft_agenda.id, (data) => Object.assign(data, { time_plan_title: "Draft Time Plan", remote_participation: "TBD", time_plan: [{ date: "TBD", session: "TBD", group: "TBD", items: "TBD" }] }))
    const text = docxText(bytes).join("\n")
    expect(text).toContain("Annex A. Remote participation information")
    expect(text).toContain("Annex B. Draft Time Plan")
    expect(text).not.toMatch(/\{\{|\}\}/)
  })
})
